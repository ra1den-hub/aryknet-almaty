"""Live resident marks: POST /analyze-photo with share="true" -> GET /signals (mock Claude, no network)."""

from __future__ import annotations

import math

import pytest
from fastapi.testclient import TestClient

from app import main, photo_ai
from app.main import app, get_photo_analyzer, photo_limiter, signal_store, signals_limiter
from app.signals import GRID_M, MAX_SIGNALS, PER_CLIENT, SIGNAL_TTL_S, SignalStore, snap
from test_photo import GOOD_AI, ORIGIN, FakeClient, jpeg_bytes, post_photo

PILOT = (43.2456, 76.94801)  # on a_n008_n014_R (pilot)
CITY = (43.1572, 77.0583)  # outside every built area


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture()
def fake() -> FakeClient:
    return FakeClient()


@pytest.fixture()
def client(fake: FakeClient):
    photo_limiter.reset()
    signals_limiter.reset()
    signal_store.reset()
    app.dependency_overrides[get_photo_analyzer] = lambda: photo_ai.ClaudePhotoAnalyzer(fake)  # type: ignore[arg-type]
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.pop(get_photo_analyzer, None)
    photo_limiter.reset()
    signals_limiter.reset()
    signal_store.reset()


def share_photo(client: TestClient, at: tuple[float, float] | None = PILOT, share: str | None = "true"):
    extra: dict[str, str] = {}
    if at:
        extra.update(lat=f"{at[0]:.5f}", lon=f"{at[1]:.5f}")
    if share is not None:
        extra["share"] = share
    return post_photo(client, jpeg_bytes(), extra=extra, headers={"Origin": ORIGIN})


def live(client: TestClient) -> list[dict]:
    r = client.get("/signals", headers={"Origin": ORIGIN})
    assert r.status_code == 200, r.text
    assert r.json()["ttl_s"] == int(SIGNAL_TTL_S)
    return r.json()["signals"]


# ------------------------------------------------------------------ the API


def test_no_share_no_signal(client):
    r = share_photo(client, share=None)
    assert r.status_code == 200 and r.json()["shared"] is False
    r = share_photo(client, share="false")
    assert r.status_code == 200 and r.json()["shared"] is False
    assert live(client) == []


def test_shared_signal_is_coarse_and_carries_no_photo(client):
    r = share_photo(client)
    assert r.status_code == 200, r.text
    assert r.json()["shared"] is True
    [sig] = live(client)
    assert set(sig) == {"lat", "lon", "verdict", "area", "age_s"}
    assert sig["verdict"] == "clean" and sig["area"] == r.json()["location"]["area"] and sig["age_s"] == 0
    assert sig["area"] is not None
    assert (sig["lat"], sig["lon"]) == snap(*PILOT)
    # the exact point is not echoed back
    assert (sig["lat"], sig["lon"]) != PILOT


def test_share_without_a_point_keeps_nothing(client):
    r = share_photo(client, at=None)
    assert r.status_code == 200 and r.json()["shared"] is False
    assert live(client) == []


def test_point_outside_the_areas_has_no_area(client):
    assert share_photo(client, at=CITY).json()["shared"] is True
    [sig] = live(client)
    assert sig["area"] is None


def test_not_an_aryk_is_never_shared(client, fake):
    fake.set_response({**GOOD_AI, "is_aryk": False, "classes": [], "k_clog": 0})
    r = share_photo(client)
    assert r.json()["verdict"] == "not_aryk" and r.json()["shared"] is False
    assert live(client) == []


@pytest.mark.parametrize("value", ["yes", "1", "TRUE"])
def test_422_bad_share(client, fake, value):
    r = share_photo(client, share=value)
    assert r.status_code == 422
    assert r.json()["detail"][0]["loc"] == ["body", "share"]
    assert fake.calls == [] and live(client) == []


def test_422_oversized_share_field(client, fake):
    r = share_photo(client, share="x" * 17)
    assert r.status_code == 422
    assert fake.calls == [] and live(client) == []


def test_failed_analysis_keeps_nothing(client, fake):
    fake.set_response("not json at all")
    r = share_photo(client)
    assert r.status_code == 502
    assert live(client) == []


def test_signals_foreign_origin_403(client):
    r = client.get("/signals", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403 and r.json() == {"detail": "origin_not_allowed"}


def test_signals_without_origin_and_cors_header(client):
    assert client.get("/signals").status_code == 200
    r = client.get("/signals", headers={"Origin": ORIGIN})
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert r.headers["cache-control"] == "no-store"


def test_signals_rate_limited(client):
    for _ in range(main.SIGNALS_PER_MINUTE):
        assert client.get("/signals").status_code == 200
    r = client.get("/signals")
    assert r.status_code == 429 and r.json() == {"detail": "rate_limited"}
    assert int(r.headers["retry-after"]) >= 1


def test_signals_rejects_post(client):
    assert client.post("/signals", json={}).status_code == 405


# ------------------------------------------------------------------ the store


def test_snap_is_about_50_m_and_stable():
    lat, lon = 43.2456, 76.94801
    s_lat, s_lon = snap(lat, lon)
    dy = (s_lat - lat) * 111_320
    dx = (s_lon - lon) * 111_320 * math.cos(math.radians(lat))
    assert math.hypot(dx, dy) <= GRID_M  # at most half a diagonal of the cell
    assert snap(s_lat, s_lon) == (s_lat, s_lon)
    # two points ~10 m apart in the middle of a cell share it
    assert snap(*snap(lat, lon)) == snap(s_lat + 0.00005, s_lon + 0.00005)


def test_ttl_10_minutes():
    clock = Clock()
    store = SignalStore(clock=clock)
    store.add(*PILOT, "clean", "pilot", "1.1.1.1")
    clock.now += SIGNAL_TTL_S - 1
    assert len(store.live()) == 1 and store.live()[0]["age_s"] == int(SIGNAL_TTL_S - 1)
    clock.now += 1
    assert store.live() == []


def test_at_most_200_newest_first():
    clock = Clock()
    store = SignalStore(clock=clock)
    for i in range(MAX_SIGNALS + 50):
        clock.now += 1
        store.add(43.2 + i * 0.001, 76.9, "clean", None, f"10.0.{i // 250}.{i % 250}")
    items = store.live()
    assert len(items) == MAX_SIGNALS
    assert [s["age_s"] for s in items] == sorted(s["age_s"] for s in items)  # newest first
    assert items[0]["lat"] == snap(43.2 + (MAX_SIGNALS + 49) * 0.001, 76.9)[0]


def test_one_client_holds_at_most_three_marks():
    clock = Clock()
    store = SignalStore(clock=clock)
    for i in range(PER_CLIENT + 4):
        clock.now += 1
        store.add(43.2 + i * 0.01, 76.9, "flooded", "pilot", "2001:db8::1")
    # the same /64 counts as one client
    store.add(43.9, 76.9, "flooded", "pilot", "2001:db8::abcd")
    assert len(store.live()) == PER_CLIENT
    store.add(43.9, 76.9, "ok", None, "5.5.5.5")
    assert len(store.live()) == PER_CLIENT + 1


@pytest.mark.parametrize("verdict", ["not_aryk", "weird"])
def test_store_refuses_other_verdicts(verdict):
    store = SignalStore()
    assert store.add(*PILOT, verdict, None, "1.1.1.1") is False
    assert store.live() == []


def test_store_refuses_non_finite_points():
    store = SignalStore()
    assert store.add(math.nan, 76.9, "clean", None, "1.1.1.1") is False
    assert store.live() == []
