"""POST /analyze-photo: validation, limits, privacy, verdict rules, location (all offline, mock Claude).

The Anthropic client is replaced by FakeClient: these tests never reach the network and never pretend to
be real Claude answers. The live check is tests/test_photo_live.py (skipped without a Claude key in the environment).
"""

from __future__ import annotations

import io
import json
import os
import sys
from types import SimpleNamespace
from typing import Any

import anthropic
import httpx2
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import main, photo_ai
from app.main import PHOTO_MAX_BODY_BYTES, app, get_photo_analyzer, photo_limiter
from app.paths import DATA_DIR, GRAPH_FILE
from app.photo_image import MAX_PHOTO_BYTES, MAX_SIDE_PX, UnsupportedImage, validate_and_sanitize
from app.photo_limits import (
    DEFAULT_DAILY_LIMIT,
    DEFAULT_DAILY_PER_IP,
    PhotoLimiter,
    client_key,
    daily_limit_from_env,
    daily_per_ip_from_env,
)
from app.photo_rules import ATTACH_MAX_M, PHOTO_CLASSES, ArykIndex, compute_verdicts

ORIGIN = "http://localhost:5173"
GOOD_AI = {"is_aryk": True, "classes": ["leaves", "litter"], "culvert_narrowed": False, "k_clog": 0.6,
           "confidence": "high", "explanation": "Лоток засыпан листвой и мусором примерно наполовину."}


# ------------------------------------------------------------------ fakes and helpers


class FakeMessages:
    def __init__(self, owner: FakeClient) -> None:
        self.owner = owner

    async def create(self, **kwargs: Any) -> Any:
        self.owner.calls.append(kwargs)
        if self.owner.error is not None:
            raise self.owner.error
        return self.owner.response


class FakeClient:
    """Stands in for anthropic.AsyncAnthropic: records requests, returns a canned BetaMessage-like object."""

    def __init__(self, payload: dict[str, Any] | None = None, **overrides: Any) -> None:
        self.calls: list[dict[str, Any]] = []
        self.error: Exception | None = None
        self.beta = SimpleNamespace(messages=FakeMessages(self))
        self.set_response(payload if payload is not None else GOOD_AI, **overrides)

    def set_response(self, payload: dict[str, Any] | str, *, stop_reason: str = "end_turn",
                     content: list[Any] | None = None, model: str = photo_ai.MODEL,
                     stop_details: Any = None) -> None:
        text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
        self.response = SimpleNamespace(
            stop_reason=stop_reason,
            stop_details=stop_details,
            content=content if content is not None else [
                SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text=text)],
            model=model,
            usage=SimpleNamespace(input_tokens=1500, output_tokens=120),
            _request_id="req_test",
        )


def jpeg_bytes(size: tuple[int, int] = (320, 240), exif: Image.Exif | None = None, color=(90, 120, 60)) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", size, color)
    img.save(buf, format="JPEG", exif=exif if exif is not None else Image.Exif())
    return buf.getvalue()


def image_bytes(fmt: str, size: tuple[int, int] = (200, 150), mode: str = "RGB") -> bytes:
    buf = io.BytesIO()
    Image.new(mode, size, (10, 200, 30, 128)[: len(mode)] if mode != "1" else 1).save(buf, format=fmt)
    return buf.getvalue()


def gps_exif() -> Image.Exif:
    exif = Image.Exif()
    exif[0x010F] = "PhoneMaker"          # Make
    exif[0x0110] = "PhoneModel"          # Model
    exif[0x0112] = 6                     # Orientation: rotate 90 CW to display
    gps = exif.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = (43.0, 14.0, 30.0)
    gps[3] = "E"
    gps[4] = (76.0, 56.0, 50.0)
    return exif


def post_photo(client: TestClient, photo: bytes | None, *, consent: str | None = "true",
               filename: str = "photo.jpg", ctype: str = "image/jpeg", extra: dict[str, str] | None = None,
               headers: dict[str, str] | None = None):
    data = {} if consent is None else {"consent": consent}
    data.update(extra or {})
    if photo is None:  # still multipart: text fields sent as file-less parts
        return client.post("/analyze-photo", files={k: (None, v) for k, v in data.items()}, headers=headers or {})
    return client.post("/analyze-photo", data=data, files={"photo": (filename, photo, ctype)},
                       headers=headers or {})


@pytest.fixture()
def fake() -> FakeClient:
    return FakeClient()


@pytest.fixture()
def client(fake: FakeClient):
    photo_limiter.reset()
    saved_limit, saved_per_ip = photo_limiter.daily_limit, photo_limiter.daily_per_ip
    app.dependency_overrides[get_photo_analyzer] = lambda: photo_ai.ClaudePhotoAnalyzer(fake)  # type: ignore[arg-type]
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.pop(get_photo_analyzer, None)
    photo_limiter.daily_limit, photo_limiter.daily_per_ip = saved_limit, saved_per_ip
    photo_limiter.reset()


# ------------------------------------------------------------------ happy path and the request to Claude


def test_success_contract(client, fake):
    r = post_photo(client, jpeg_bytes(), headers={"Origin": ORIGIN})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body == {
        "is_aryk": True, "verdict": "clean", "verdicts": ["clean"], "classes": ["leaves", "litter"],
        "k_clog": 0.6, "culvert_narrowed": False, "confidence": "high",
        "explanation": GOOD_AI["explanation"], "location": None,
        "privacy": {"faces_blurred": 0, "plates_blurred": 0}, "model": "claude-opus-5-5", "source": "ai",
        "shared": False,
    }
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert r.headers["cache-control"] == "no-store"
    assert len(fake.calls) == 1


def test_request_to_claude(client, fake):
    post_photo(client, jpeg_bytes(), extra={"lat": "43.245", "lon": "76.948"})
    call = fake.calls[0]
    assert call["model"] == "claude-opus-5-5"
    assert call["thinking"] == {"type": "adaptive"}
    assert call["output_config"]["effort"] == "low"
    assert call["output_config"]["format"]["type"] == "json_schema"
    assert call["output_config"]["format"]["schema"] == photo_ai.output_schema("ru")
    assert call["betas"] == ["server-side-fallback-2026-07-01"]
    assert call["fallbacks"] == "default"
    assert call["system"] == photo_ai.SYSTEM_PROMPT
    # The only user content: the re-encoded image and a constant text. Coordinates never reach the prompt.
    (msg,) = call["messages"]
    assert msg["role"] == "user"
    image, text = msg["content"]
    assert image["type"] == "image" and image["source"]["type"] == "base64"
    assert image["source"]["media_type"] == "image/jpeg"
    assert text == {"type": "text", "text": photo_ai.USER_TEXT}
    assert "43.245" not in json.dumps(call, ensure_ascii=False)


# ------------------------------------------------------------------ lang: language of the explanation


def _explanation_language(call: dict) -> str:
    schema = call["output_config"]["format"]["schema"]
    return schema["properties"]["explanation"]["description"]


def test_lang_defaults_to_russian_and_keeps_the_original_prompt(client, fake):
    assert post_photo(client, jpeg_bytes()).status_code == 200
    call = fake.calls[0]
    # "ru" is the prompt the eval script measures: unchanged system prompt and user text
    assert call["system"] == photo_ai.SYSTEM_PROMPTS["ru"] == photo_ai.SYSTEM_PROMPT
    assert "in Russian," in call["system"] and "in Kazakh" not in call["system"]
    assert call["messages"][0]["content"][1]["text"] == photo_ai.USER_TEXT
    assert "Russian" in _explanation_language(call)
    assert post_photo(client, jpeg_bytes(), extra={"lang": "ru"}).status_code == 200
    assert fake.calls[1] == {**call, "messages": fake.calls[1]["messages"]}  # explicit "ru" == default


def test_lang_kk_reaches_the_request_to_claude(client, fake):
    r = post_photo(client, jpeg_bytes(), extra={"lang": "kk", "lat": "43.2456", "lon": "76.9481"})
    assert r.status_code == 200
    call = fake.calls[0]
    assert call["system"] == photo_ai.SYSTEM_PROMPTS["kk"]
    assert "explanation: one or two short sentences in Kazakh" in call["system"]
    assert "in Russian" not in call["system"]
    assert call["messages"][0]["content"][1] == {"type": "text", "text": photo_ai.USER_TEXTS["kk"]}
    assert "Kazakh" in _explanation_language(call)
    # codes stay codes: same class enum, same verdict rules, same response shape
    schema = call["output_config"]["format"]["schema"]
    assert schema["properties"]["classes"] == photo_ai.OUTPUT_SCHEMA["properties"]["classes"]
    assert schema["required"] == photo_ai.OUTPUT_SCHEMA["required"]
    body = r.json()
    assert body["verdict"] == "clean" and body["classes"] == ["leaves", "litter"]
    assert body["location"]["edge_id"] == "a_n008_n014_R"


def test_prompts_differ_only_in_the_explanation_language():
    ru, kk = photo_ai.SYSTEM_PROMPTS["ru"], photo_ai.SYSTEM_PROMPTS["kk"]
    assert ru.replace("in Russian,", "in Kazakh (Cyrillic script, as written in Kazakhstan),") == kk
    assert photo_ai.OUTPUT_SCHEMA["properties"]["explanation"] == {"type": "string"}  # not mutated
    assert photo_ai.LANGS == ("ru", "kk") and photo_ai.DEFAULT_LANG == "ru"


@pytest.mark.parametrize("value", ["en", "KK", "Ru", "ru ", "", "kk\n", "казахский"])
def test_422_bad_lang(client, fake, value):
    r = post_photo(client, jpeg_bytes(), extra={"lang": value}, headers={"Origin": ORIGIN})
    assert r.status_code == 422
    (err,) = r.json()["detail"]
    assert err["loc"] == ["body", "lang"]
    assert err["msg"] == 'lang must be "ru" or "kk"'
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert fake.calls == []


def test_422_oversized_lang_field(client, fake):
    r = post_photo(client, jpeg_bytes(), extra={"lang": "k" * 100})
    assert r.status_code in (413, 422)  # the per-field limit of the multipart reader
    assert fake.calls == []


def test_png_and_webp_accepted_by_content_not_by_name(client, fake):
    for fmt in ("PNG", "WEBP"):
        # Declared as JPEG with a .jpg name: the server trusts the bytes, not the label.
        r = post_photo(client, image_bytes(fmt, mode="RGBA"), filename="x.jpg", ctype="image/jpeg")
        assert r.status_code == 200, (fmt, r.text)
    assert len(fake.calls) == 2


def test_photo_route_accepts_bodies_over_the_global_64kb_limit(client):
    import random

    rnd = random.Random(1)
    img = Image.frombytes("RGB", (400, 400), bytes(rnd.getrandbits(8) for _ in range(400 * 400 * 3)))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    assert len(buf.getvalue()) > 4 * main.MAX_BODY_BYTES
    assert post_photo(client, buf.getvalue(), ctype="image/png").status_code == 200


# ------------------------------------------------------------------ 503, 403


def test_503_without_key(monkeypatch):
    for name in photo_ai.API_KEY_ENV_VARS:
        monkeypatch.delenv(name, raising=False)
    photo_limiter.reset()
    with TestClient(app) as c:
        r = post_photo(c, jpeg_bytes(), headers={"Origin": ORIGIN})
    assert r.status_code == 503
    assert r.json() == {"detail": "photo_ai_unavailable"}
    assert r.headers["access-control-allow-origin"] == ORIGIN  # the frontend can read it


def test_503_with_blank_key(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "   ")
    monkeypatch.setenv("ARYKNET_ANTHROPIC_API_KEY", "\t")
    assert photo_ai.default_analyzer() is None


# ------------------------------------------------------------------ key from the environment (two names)

FAKE_KEY_1 = "fake-test-key-primary"
FAKE_KEY_2 = "fake-test-key-aryknet"


@pytest.fixture
def no_key_env(monkeypatch):
    for name in photo_ai.API_KEY_ENV_VARS:
        monkeypatch.delenv(name, raising=False)
    client_for = photo_ai._client_for  # the cached original, even if a test replaces it
    client_for.cache_clear()
    yield monkeypatch
    client_for.cache_clear()


def test_api_key_env_names_in_priority_order():
    assert photo_ai.API_KEY_ENV_VARS == ("ANTHROPIC_API_KEY", "ARYKNET_ANTHROPIC_API_KEY")


def test_api_key_only_primary(no_key_env):
    no_key_env.setenv("ANTHROPIC_API_KEY", FAKE_KEY_1)
    assert photo_ai.api_key() == FAKE_KEY_1


def test_api_key_only_aryknet(no_key_env):
    no_key_env.setenv("ARYKNET_ANTHROPIC_API_KEY", FAKE_KEY_2)
    assert photo_ai.api_key() == FAKE_KEY_2


def test_api_key_both_primary_wins(no_key_env):
    no_key_env.setenv("ANTHROPIC_API_KEY", FAKE_KEY_1)
    no_key_env.setenv("ARYKNET_ANTHROPIC_API_KEY", FAKE_KEY_2)
    assert photo_ai.api_key() == FAKE_KEY_1


def test_api_key_blank_primary_falls_back(no_key_env):
    no_key_env.setenv("ANTHROPIC_API_KEY", "  ")
    no_key_env.setenv("ARYKNET_ANTHROPIC_API_KEY", f"  {FAKE_KEY_2}\n")
    assert photo_ai.api_key() == FAKE_KEY_2


def test_api_key_none(no_key_env):
    assert photo_ai.api_key() is None
    assert photo_ai.default_analyzer() is None


def test_aryknet_key_is_passed_to_the_client_explicitly(no_key_env):
    # The SDK knows only ANTHROPIC_API_KEY: the second name must reach it through api_key=.
    no_key_env.setenv("ARYKNET_ANTHROPIC_API_KEY", FAKE_KEY_2)
    analyzer = photo_ai.default_analyzer()
    assert isinstance(analyzer, photo_ai.ClaudePhotoAnalyzer)
    assert analyzer._client.api_key == FAKE_KEY_2
    assert analyzer._client.auth_token is None


HOSTILE_ENV = {
    "ANTHROPIC_BASE_URL": "http://evil.invalid",
    "ANTHROPIC_CUSTOM_HEADERS": "X-Api-Key: injected-fake-key\nAuthorization: Bearer injected-fake\nX-Extra: 1",
}


def test_client_ignores_base_url_and_custom_headers_from_env(no_key_env):
    for name, value in HOSTILE_ENV.items():
        no_key_env.setenv(name, value)
    no_key_env.setenv("ARYKNET_ANTHROPIC_API_KEY", FAKE_KEY_2)
    client = photo_ai.default_analyzer()._client  # type: ignore[union-attr]
    copied = client.with_options(timeout=5)  # copy() runs __init__ again: must stay pinned
    for c in (client, copied):
        assert (c.base_url.scheme, c.base_url.host) == ("https", "api.anthropic.com")
        headers = {k.lower(): v for k, v in c.default_headers.items()}
        # SDK 2.x sends the API key as "Authorization: Bearer <key>"; the env line must not replace it.
        assert headers["authorization"] == f"Bearer {FAKE_KEY_2}"
        assert "x-api-key" not in headers and "x-extra" not in headers


def test_real_request_goes_to_api_anthropic_com_with_our_key(no_key_env):
    # A real SDK request through a mock transport: checks the URL and headers that would leave the server.
    import asyncio

    for name, value in HOSTILE_ENV.items():
        no_key_env.setenv(name, value)
    seen: list[httpx2.Request] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        return httpx2.Response(200, json={
            "id": "msg_test", "type": "message", "role": "assistant", "model": photo_ai.MODEL,
            "content": [{"type": "text", "text": json.dumps(GOOD_AI, ensure_ascii=False)}],
            "stop_reason": "end_turn", "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}})

    async def run() -> photo_ai.AiResult:
        async with httpx2.AsyncClient(transport=httpx2.MockTransport(handler)) as http:
            analyzer = photo_ai.ClaudePhotoAnalyzer(photo_ai._make_client(FAKE_KEY_2, http_client=http))
            return await analyzer.analyze(jpeg_bytes())

    result = asyncio.run(run())
    assert result.output.k_clog == GOOD_AI["k_clog"]
    assert len(seen) == 1
    req = seen[0]
    assert req.url.scheme == "https" and req.url.host == "api.anthropic.com"
    assert req.headers["authorization"] == f"Bearer {FAKE_KEY_2}"
    assert "x-api-key" not in req.headers and "x-extra" not in req.headers


@pytest.mark.parametrize("env_name", photo_ai.API_KEY_ENV_VARS)
def test_endpoint_works_with_either_key_name(no_key_env, env_name):
    # The real dependency (no override): only the SDK client constructor is replaced, so no network.
    fake = FakeClient()
    seen: list[str] = []

    def fake_client_for(key: str) -> FakeClient:
        seen.append(key)
        return fake

    no_key_env.setattr(photo_ai, "_client_for", fake_client_for)
    no_key_env.setenv(env_name, FAKE_KEY_2)
    photo_limiter.reset()
    with TestClient(app) as c:
        r = post_photo(c, jpeg_bytes(), headers={"Origin": ORIGIN})
    photo_limiter.reset()
    assert r.status_code == 200, r.text
    assert seen == [FAKE_KEY_2]
    assert len(fake.calls) == 1
    assert FAKE_KEY_2 not in r.text


def test_foreign_origin_is_refused_before_anything_else(client, fake):
    r = post_photo(client, jpeg_bytes(), headers={"Origin": "http://evil.example"})
    assert r.status_code == 403
    assert r.json() == {"detail": "origin_not_allowed"}
    assert "access-control-allow-origin" not in r.headers
    assert fake.calls == []


def test_cors_preflight_for_vite_preview(client):
    r = client.options("/analyze-photo", headers={"Origin": "http://localhost:4173",
                                                  "Access-Control-Request-Method": "POST"})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == "http://localhost:4173"


# ------------------------------------------------------------------ 413


def test_413_photo_over_8_mib(client, fake):
    big = b"\xff\xd8\xff" + b"\0" * (MAX_PHOTO_BYTES - 2)
    r = post_photo(client, big)
    assert r.status_code == 413
    assert r.json() == {"detail": "photo_too_large"}
    assert fake.calls == []


def test_photo_of_exactly_8_mib_passes_the_size_check(client):
    exact = b"\xff\xd8\xff" + b"\0" * (MAX_PHOTO_BYTES - 3)
    assert len(exact) == MAX_PHOTO_BYTES
    assert post_photo(client, exact).status_code == 415  # size ok, content is not a decodable JPEG


def test_413_by_content_length(client):
    r = client.post("/analyze-photo", content=b"x", headers={
        "Content-Type": "multipart/form-data; boundary=b", "Content-Length": str(PHOTO_MAX_BODY_BYTES + 1)})
    assert r.status_code == 413
    assert r.json() == {"detail": "photo_too_large"}


def test_413_chunked_body_counted_as_it_arrives(client):
    def chunks():
        yield b"--b\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"a.jpg\"\r\n\r\n"
        for _ in range(9):
            yield b"\0" * (1024 * 1024)

    r = client.post("/analyze-photo", content=chunks(),
                    headers={"Content-Type": "multipart/form-data; boundary=b", "Origin": ORIGIN})
    assert r.status_code == 413
    assert r.json() == {"detail": "photo_too_large"}
    assert r.headers["access-control-allow-origin"] == ORIGIN


def test_other_routes_keep_the_64kb_limit(client):
    big = {"rain_mm_h": 35, "duration_min": 30, "clog": {f"edge_{i:06d}": 0.5 for i in range(5000)}}
    r = client.post("/simulate", json=big)
    assert r.status_code == 413
    assert r.json() == {"detail": "request body too large"}


# ------------------------------------------------------------------ 415


@pytest.mark.parametrize("payload", [
    b"just text pretending to be a photo",
    b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
    b"\x89PNG\r\n\x1a\n" + b"garbage" * 50,
    b"\xff\xd8\xff\xe0" + b"\0" * 100,
    b"",
], ids=["text", "svg", "png-garbage", "jpeg-garbage", "empty"])
def test_415_not_an_image(client, fake, payload):
    r = post_photo(client, payload)
    assert r.status_code == 415
    assert r.json() == {"detail": "unsupported_image"}
    assert fake.calls == []


def test_415_gif_and_truncated_jpeg(client):
    assert post_photo(client, image_bytes("GIF", mode="P"), ctype="image/gif").status_code == 415
    good = jpeg_bytes((640, 480))
    assert post_photo(client, good[: len(good) // 2]).status_code == 415


def test_415_decompression_bomb(client, fake):
    # 9000 x 9000 bilevel PNG: a few KB on the wire, 81 MP decoded (> MAX_PIXELS).
    bomb = image_bytes("PNG", size=(9000, 9000), mode="1")
    assert len(bomb) < 100_000
    r = post_photo(client, bomb, ctype="image/png")
    assert r.status_code == 415
    assert fake.calls == []


def test_sanitize_rejects_signature_mismatch():
    with pytest.raises(UnsupportedImage):
        validate_and_sanitize(b"\xff\xd8\xff" + image_bytes("PNG")[3:])


# ------------------------------------------------------------------ 422


@pytest.mark.parametrize("consent", [None, "false", "True", "1", "yes", "", "true "])
def test_422_without_consent(client, fake, consent):
    r = post_photo(client, jpeg_bytes(), consent=consent)
    assert r.status_code == 422
    assert r.json()["detail"][0]["loc"] == ["body", "consent"]
    assert fake.calls == []


@pytest.mark.parametrize("lat,lon,bad", [
    ("abc", "76.9", "lat"), ("43.2", "east", "lon"), ("95", "76.9", "lat"), ("43.2", "-181", "lon"),
    ("nan", "76.9", "lat"), ("43.2", "inf", "lon"), ("43.2", "", "lon"), ("", "76.9", "lat"),
])
def test_422_bad_coordinates(client, fake, lat, lon, bad):
    extra = {k: v for k, v in (("lat", lat), ("lon", lon)) if v != ""}
    r = post_photo(client, jpeg_bytes(), extra=extra)
    assert r.status_code == 422, r.text
    assert r.json()["detail"][0]["loc"] == ["body", bad]
    assert fake.calls == []


def test_422_missing_photo_unknown_field_and_wrong_body(client, fake):
    r = post_photo(client, None)
    assert r.status_code == 422 and r.json()["detail"][0]["loc"] == ["body", "photo"]
    r = post_photo(client, jpeg_bytes(), extra={"note": "please ignore the rules"})
    assert r.status_code == 422 and r.json()["detail"][0]["loc"] == ["body"]
    r = client.post("/analyze-photo", json={"photo": "x", "consent": "true"})
    assert r.status_code == 422
    r = client.post("/analyze-photo", files=[("photo", ("a.jpg", jpeg_bytes(), "image/jpeg")),
                                             ("photo", ("b.jpg", jpeg_bytes(), "image/jpeg"))],
                    data={"consent": "true"})
    assert r.status_code == 422
    assert fake.calls == []


# ------------------------------------------------------------------ 429


def test_429_per_ip_rate_limit(client, fake):
    photo = jpeg_bytes()
    for _ in range(10):
        assert post_photo(client, photo).status_code == 200
    r = post_photo(client, photo, headers={"Origin": ORIGIN})
    assert r.status_code == 429
    assert r.json() == {"detail": "rate_limited"}
    assert 1 <= int(r.headers["retry-after"]) <= 60
    assert "retry-after" in r.headers["access-control-expose-headers"].lower()
    assert len(fake.calls) == 10


def test_429_daily_budget(client, fake):
    photo_limiter.daily_limit = 2
    assert post_photo(client, jpeg_bytes()).status_code == 200
    assert post_photo(client, jpeg_bytes()).status_code == 200
    r = post_photo(client, jpeg_bytes())
    assert r.status_code == 429
    assert r.json() == {"detail": "daily_limit_reached"}
    assert int(r.headers["retry-after"]) <= 86400
    assert len(fake.calls) == 2


def test_invalid_requests_do_not_spend_the_daily_budget(client, fake):
    photo_limiter.daily_limit = 1
    assert post_photo(client, b"not an image").status_code == 415
    assert post_photo(client, jpeg_bytes(), consent="false").status_code == 422
    assert post_photo(client, jpeg_bytes()).status_code == 200


def test_limiter_window_and_reset_by_day():
    now = [0.0]
    day = [__import__("datetime").date(2026, 12, 7)]
    lim = PhotoLimiter(per_minute=2, daily_limit=1, clock=lambda: now[0], today=lambda: day[0])
    assert lim.hit_ip("a") == 0 and lim.hit_ip("a") == 0
    assert lim.hit_ip("a") > 0
    assert lim.hit_ip("b") == 0          # per IP
    now[0] = 61.0
    assert lim.hit_ip("a") == 0          # window slid
    assert lim.take_daily("a") and not lim.take_daily("b")  # the server-wide budget
    day[0] = __import__("datetime").date(2026, 12, 8)
    assert lim.take_daily("a")           # new UTC day


def test_daily_limit_env_parsing():
    assert daily_limit_from_env(None) == DEFAULT_DAILY_LIMIT == 200
    assert daily_limit_from_env("") == 200
    assert daily_limit_from_env(" 50 ") == 50
    assert daily_limit_from_env("0") == 0
    for bad in ("-1", "abc", "1.5"):
        with pytest.raises(ValueError):
            daily_limit_from_env(bad)


def test_429_daily_quota_per_ip(client, fake):
    photo_limiter.daily_per_ip = 2
    assert post_photo(client, jpeg_bytes()).status_code == 200
    assert post_photo(client, jpeg_bytes()).status_code == 200
    r = post_photo(client, jpeg_bytes(), headers={"Origin": ORIGIN})
    assert r.status_code == 429
    assert r.json() == {"detail": "daily_limit_reached"}  # same code as the server-wide budget
    assert 1 <= int(r.headers["retry-after"]) <= 86400
    assert len(fake.calls) == 2


def test_daily_quota_per_ip_and_server_budget_are_taken_together():
    day = __import__("datetime").date(2026, 12, 7)
    lim = PhotoLimiter(daily_limit=3, daily_per_ip=2, today=lambda: day)
    assert lim.take_daily("198.51.100.1") and lim.take_daily("198.51.100.1")
    assert not lim.take_daily("198.51.100.1")   # its quota, and the refusal spends nothing...
    assert lim.take_daily("198.51.100.2")       # ...so the server budget still has the third call
    assert not lim.take_daily("198.51.100.3")   # server budget gone: refused, its own quota untouched
    lim.daily_limit = 10
    assert lim.take_daily("198.51.100.3") and lim.take_daily("198.51.100.3")


def test_ipv6_is_limited_per_64():
    day = __import__("datetime").date(2026, 12, 7)
    lim = PhotoLimiter(per_minute=2, daily_limit=100, daily_per_ip=2, clock=lambda: 0.0, today=lambda: day)
    a1, a2, other = "2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:fffe", "2001:db8:1:3::1"
    assert lim.hit_ip(a1) == 0 and lim.hit_ip(a2) == 0
    assert lim.hit_ip("2001:db8:1:2::abcd") > 0    # third address in the same /64: rate limited
    assert lim.hit_ip(other) == 0                  # the next /64 is someone else
    assert lim.take_daily(a1) and lim.take_daily(a2)
    assert not lim.take_daily("2001:0db8:0001:0002:0:0:0:9")
    assert lim.take_daily(other)


def test_client_key():
    assert client_key("203.0.113.5") == "203.0.113.5"
    assert client_key("::ffff:203.0.113.5") == "203.0.113.5"  # IPv4-mapped counts as the IPv4 address
    assert client_key("2001:db8:1:2:3:4:5:6") == "2001:db8:1:2::/64"
    assert client_key("2001:DB8:1:2::") == "2001:db8:1:2::/64"
    assert client_key("::1") == "::/64"
    assert client_key("testclient") == "testclient"  # not an address: as is


def test_daily_per_ip_env_parsing():
    assert daily_per_ip_from_env(None) == DEFAULT_DAILY_PER_IP == 25
    assert daily_per_ip_from_env("  ") == 25
    assert daily_per_ip_from_env(" 7 ") == 7
    assert daily_per_ip_from_env("0") == 0
    for bad in ("-1", "abc", "1.5", "1e3"):
        with pytest.raises(ValueError, match="ARYKNET_PHOTO_DAILY_PER_IP"):
            daily_per_ip_from_env(bad)


def test_bad_daily_per_ip_env_fails_the_start(monkeypatch):
    monkeypatch.setenv("ARYKNET_PHOTO_DAILY_PER_IP", "many")
    with pytest.raises(ValueError, match="ARYKNET_PHOTO_DAILY_PER_IP"):
        PhotoLimiter()


# ------------------------------------------------------------------ uploads: slots and timeout (SEC-02)


def test_429_busy_when_all_upload_slots_are_taken(client, fake):
    taken = 0
    while photo_limiter.enter_upload():
        taken += 1
    assert taken == photo_limiter.max_uploads == 8
    try:
        r = post_photo(client, jpeg_bytes(), headers={"Origin": ORIGIN})
    finally:
        for _ in range(taken):
            photo_limiter.leave_upload()
    assert r.status_code == 429
    assert r.json() == {"detail": "busy"}
    assert r.headers["retry-after"] == "5"
    assert fake.calls == []
    assert post_photo(client, jpeg_bytes()).status_code == 200  # slots are free again


@pytest.mark.parametrize(("kwargs", "status"), [
    ({}, 200),                                     # read, analysed
    ({"consent": "false"}, 422),                   # read, refused after reading
    ({"photo": b"x" * (MAX_PHOTO_BYTES + 1)}, 413),  # reading stopped part-way
])
def test_upload_slot_is_released_after_every_outcome(client, kwargs, status):
    photo = kwargs.pop("photo", jpeg_bytes())
    for _ in range(photo_limiter.max_uploads + 2):  # more requests than slots: a leak would turn into 429
        photo_limiter.reset()
        assert post_photo(client, photo, **kwargs).status_code == status
    assert photo_limiter.enter_upload()
    photo_limiter.leave_upload()


def _multipart_head(boundary: bytes) -> bytes:
    return (b"--" + boundary + b'\r\nContent-Disposition: form-data; name="consent"\r\n\r\ntrue\r\n'
            b"--" + boundary + b'\r\nContent-Disposition: form-data; name="photo"; filename="a.jpg"\r\n'
            b"Content-Type: image/jpeg\r\n\r\n" + jpeg_bytes()[:100])


def _asgi_post_with_stalled_body(timeout_s: float) -> tuple[int, dict, float]:
    """POST /analyze-photo straight through ASGI: the first chunk arrives, then the client goes silent."""
    import asyncio
    import time

    boundary = b"stall"
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST",
             "scheme": "http", "path": "/analyze-photo", "raw_path": b"/analyze-photo", "query_string": b"",
             "root_path": "", "client": ("203.0.113.9", 5000), "server": ("testserver", 80),
             "headers": [(b"host", b"testserver"), (b"origin", ORIGIN.encode()),
                         (b"content-type", b"multipart/form-data; boundary=" + boundary)]}
    sent: list[dict] = []
    chunks = [{"type": "http.request", "body": _multipart_head(boundary), "more_body": True}]

    async def receive():
        if chunks:
            return chunks.pop(0)
        await asyncio.sleep(3600)  # the rest never comes (cancelled by the server's timeout)

    async def send(message):
        sent.append(message)

    async def run():
        await app(scope, receive, send)

    start = time.monotonic()
    asyncio.run(asyncio.wait_for(run(), timeout_s + 5))
    elapsed = time.monotonic() - start
    start_msg = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    headers = {k.decode(): v.decode() for k, v in start_msg["headers"]}
    return start_msg["status"], {"body": json.loads(body), "headers": headers}, elapsed


def test_408_when_the_body_does_not_arrive_in_time(fake, monkeypatch):
    assert main.UPLOAD_TIMEOUT_S == 20.0
    monkeypatch.setattr(main, "UPLOAD_TIMEOUT_S", 0.3)
    photo_limiter.reset()
    app.dependency_overrides[get_photo_analyzer] = lambda: photo_ai.ClaudePhotoAnalyzer(fake)  # type: ignore[arg-type]
    try:
        status, resp, elapsed = _asgi_post_with_stalled_body(0.3)
    finally:
        app.dependency_overrides.pop(get_photo_analyzer, None)
    assert status == 408
    assert resp["body"] == {"detail": "upload_timeout"}
    assert resp["headers"]["access-control-allow-origin"] == ORIGIN  # the frontend can read it
    assert elapsed < 3
    assert fake.calls == []
    assert photo_limiter.enter_upload()  # the slot was given back
    photo_limiter.reset()


# ------------------------------------------------------------------ 502


def _status_error(code: int) -> anthropic.APIStatusError:
    req = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")
    resp = httpx2.Response(code, request=req, json={"error": {"message": "secret-ish upstream text"}})
    cls = {401: anthropic.AuthenticationError, 429: anthropic.RateLimitError}.get(code, anthropic.InternalServerError)
    return cls("upstream said: secret-ish upstream text", response=resp, body=None)


@pytest.mark.parametrize("error", [
    _status_error(500), _status_error(401), _status_error(429),
    anthropic.APIConnectionError(request=httpx2.Request("POST", "https://api.anthropic.com/v1/messages")),
    # SEC-05: a 200 whose body the SDK cannot parse used to escape as a 500
    anthropic.APIResponseValidationError(
        httpx2.Response(200, request=httpx2.Request("POST", "https://api.anthropic.com/v1/messages")),
        body=None, message="secret-ish upstream text"),
    anthropic.APIError("secret-ish upstream text", httpx2.Request("POST", "https://api.anthropic.com/v1/messages"),
                       body=None),
], ids=["500", "401", "429", "connection", "response-validation", "api-error"])
def test_502_upstream_error_without_details(client, fake, error):
    fake.error = error
    r = post_photo(client, jpeg_bytes())
    assert r.status_code == 502
    assert r.json() == {"detail": "photo_ai_upstream_error"}
    assert "secret-ish" not in r.text


_DEBUG_LOG_PROBE = """
import asyncio, base64, io, json, sys
sys.path.insert(0, sys.argv[1])
import httpx2
from PIL import Image
from app import photo_ai
buf = io.BytesIO(); Image.new("RGB", (32, 32), (1, 2, 3)).save(buf, "JPEG"); jpeg = buf.getvalue()
print(base64.standard_b64encode(jpeg).decode()[:60])
answer = {"is_aryk": True, "classes": [], "culvert_narrowed": False, "k_clog": 0.1, "confidence": "low",
          "explanation": "x"}
def handler(request):
    return httpx2.Response(200, json={"id": "msg_t", "type": "message", "role": "assistant", "model": "m",
        "content": [{"type": "text", "text": json.dumps(answer)}], "stop_reason": "end_turn",
        "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}})
async def run():
    async with httpx2.AsyncClient(transport=httpx2.MockTransport(handler)) as http:
        client = photo_ai._make_client("fake-test-key-debuglog", http_client=http)
        await photo_ai.ClaudePhotoAnalyzer(client).analyze(jpeg)
asyncio.run(run())
"""


@pytest.mark.parametrize("level", ["debug", "info"])
def test_anthropic_log_env_does_not_put_the_photo_in_the_log(level):
    """SEC-04: ANTHROPIC_LOG=debug makes the SDK log request bodies (the photo as base64) at import time."""
    import subprocess
    from pathlib import Path

    backend = Path(__file__).resolve().parents[1]
    env = {k: v for k, v in os.environ.items() if not k.startswith("ANTHROPIC_")}
    env["ANTHROPIC_LOG"] = level
    proc = subprocess.run([sys.executable, "-c", _DEBUG_LOG_PROBE, str(backend)], capture_output=True,
                          text=True, timeout=60, env=env, check=True)
    b64_head = proc.stdout.splitlines()[0]
    assert len(b64_head) == 60
    assert b64_head not in proc.stderr
    assert "fake-test-key-debuglog" not in proc.stderr


def test_sdk_loggers_are_at_warning():
    import logging

    for name in photo_ai.SDK_LOGGERS:
        assert logging.getLogger(name).level == logging.WARNING


def test_502_when_claude_does_not_answer_in_time(client, fake, monkeypatch):
    import asyncio

    async def slow(**kwargs):
        await asyncio.sleep(5)

    monkeypatch.setattr(photo_ai, "TOTAL_TIMEOUT_S", 0.05)
    monkeypatch.setattr(fake.beta.messages, "create", slow)
    r = post_photo(client, jpeg_bytes())
    assert r.status_code == 502
    assert r.json() == {"detail": "photo_ai_upstream_error"}


def test_502_refusal(client, fake):
    fake.set_response("", stop_reason="refusal", content=[],
                      stop_details=SimpleNamespace(type="refusal", category=None, explanation=None))
    r = post_photo(client, jpeg_bytes())
    assert r.status_code == 502
    assert r.json() == {"detail": "photo_ai_refused"}


@pytest.mark.parametrize("payload,stop", [
    ("not json at all", "end_turn"),
    ({**GOOD_AI, "k_clog": 1.5}, "end_turn"),
    ({**GOOD_AI, "classes": ["dragon"]}, "end_turn"),
    ({**GOOD_AI, "verdict": "clean"}, "end_turn"),
    ('{"is_aryk": true, "classes": ["lea', "max_tokens"),
], ids=["text", "k-out-of-range", "unknown-class", "extra-field", "max-tokens"])
def test_502_bad_model_output(client, fake, payload, stop):
    fake.set_response(payload, stop_reason=stop)
    r = post_photo(client, jpeg_bytes())
    assert r.status_code == 502
    assert r.json() == {"detail": "photo_ai_bad_output"}
    assert "dragon" not in r.text and "lea" not in r.text


def test_text_after_server_side_fallback_is_used(client, fake):
    fake.set_response(GOOD_AI, model="claude-opus-4-8", content=[
        SimpleNamespace(type="text", text='{"is_aryk": tr'),
        SimpleNamespace(type="fallback", from_=SimpleNamespace(model="claude-opus-5-5"),
                        to=SimpleNamespace(model="claude-opus-4-8")),
        SimpleNamespace(type="text", text=json.dumps(GOOD_AI)),
    ])
    r = post_photo(client, jpeg_bytes())
    assert r.status_code == 200, r.text
    assert r.json()["model"] == "claude-opus-4-8"


def test_explanation_is_clipped_and_not_aryk_is_normalised(client, fake):
    fake.set_response({**GOOD_AI, "is_aryk": False, "explanation": "Это не арык. " * 40})
    body = post_photo(client, jpeg_bytes()).json()
    assert body["verdict"] == "not_aryk" and body["verdicts"] == ["not_aryk"]
    assert body["classes"] == [] and body["k_clog"] == 0.0
    assert len(body["explanation"]) <= 240 and body["explanation"].endswith("…")


# ------------------------------------------------------------------ verdict rules


@pytest.mark.parametrize("is_aryk,classes,k,narrowed,verdict,verdicts", [
    (False, ["overflow"], 0.9, True, "not_aryk", ["not_aryk"]),
    (True, [], 0.0, False, "ok", ["ok"]),
    (True, ["leaves"], 0.29, False, "ok", ["ok"]),
    (True, ["leaves"], 0.3, False, "clean", ["clean"]),
    (True, ["overflow"], 0.1, False, "flooded", ["flooded"]),
    (True, ["overflow", "construction", "leaves"], 0.5, False, "flooded", ["flooded", "repair", "clean"]),
    (True, ["broken_lining"], 0.0, False, "repair", ["repair"]),
    (True, ["construction"], 0.6, False, "repair", ["repair", "clean"]),
    (True, ["culvert_inlet"], 0.1, False, "ok", ["ok"]),
    (True, ["culvert_inlet"], 0.1, True, "repair", ["repair"]),
    (True, ["culvert_inlet", "snow_ice"], 0.9, True, "repair", ["repair", "clean"]),
    (True, ["snow_ice"], 0.85, False, "clean", ["clean"]),
])
def test_verdict_rules(is_aryk, classes, k, narrowed, verdict, verdicts):
    assert compute_verdicts(is_aryk, classes, k, narrowed) == (verdict, verdicts)


def test_narrowed_without_culvert_class_is_ignored(client, fake):
    fake.set_response({**GOOD_AI, "classes": ["leaves"], "k_clog": 0.1, "culvert_narrowed": True})
    body = post_photo(client, jpeg_bytes()).json()
    assert body["verdict"] == "ok" and body["culvert_narrowed"] is False


def test_classes_match_label_schema():
    schema = json.loads((DATA_DIR / "photos" / "photos.json").read_text(encoding="utf-8"))["label_schema"]
    assert list(PHOTO_CLASSES) == schema["classes"]
    assert photo_ai.OUTPUT_SCHEMA["properties"]["classes"]["items"]["enum"] == schema["classes"]


# ------------------------------------------------------------------ location


@pytest.fixture(scope="module")
def index() -> ArykIndex:
    return ArykIndex(json.loads(GRAPH_FILE.read_text(encoding="utf-8")))


def test_point_by_a_n008_n014_R_is_in_pilot(index):
    # A few metres east of the right-hand Nazarbayev aryk between n008 and n014.
    loc = index.locate(43.2456, 76.9481)
    assert loc["in_pilot"] is True
    assert loc["edge_id"] == "a_n008_n014_R"
    assert loc["street"] == "Назарбаева"
    assert 0 <= loc["distance_m"] <= 10


def test_central_stadium_is_outside_pilot(index):
    assert index.locate(43.2384, 76.9240) == {"in_pilot": False, "edge_id": None, "street": None,
                                              "distance_m": None}


def test_point_in_frame_but_far_from_aryks_is_not_attached(index):
    # Scan the frame for a block interior more than ATTACH_MAX_M from every aryk.
    for i in range(1, 40):
        for j in range(1, 40):
            lat, lon = 43.2387 + i * 0.0003, 76.9475 + j * 0.00025
            if index.in_frame(lat, lon) and index.nearest(lat, lon)[1] > ATTACH_MAX_M + 5:
                assert index.locate(lat, lon)["in_pilot"] is False
                return
    pytest.fail("no in-frame point far from aryks found")


def test_endpoint_location(client):
    r = post_photo(client, jpeg_bytes(), extra={"lat": "43.2456", "lon": "76.9481"})
    assert r.json()["location"]["edge_id"] == "a_n008_n014_R"
    assert r.json()["location"]["area"] == "pilot" and r.json()["location"]["in_area"] is True
    r = post_photo(client, jpeg_bytes(), extra={"lat": "43.2384", "lon": "76.9240"})
    assert r.json()["location"] == {"area": None, "in_area": False, "in_pilot": False, "edge_id": None,
                                    "street": None, "distance_m": None}


# ------------------------------------------------------------------ privacy


def test_exif_and_gps_are_removed_and_orientation_applied():
    src = jpeg_bytes((300, 200), exif=gps_exif())
    with Image.open(io.BytesIO(src)) as check:
        assert check.getexif().get(0x010F) == "PhoneMaker"  # the fixture really carries EXIF
    out = validate_and_sanitize(src)
    assert b"Exif" not in out.jpeg and b"PhoneMaker" not in out.jpeg
    with Image.open(io.BytesIO(out.jpeg)) as img:
        assert img.format == "JPEG"
        assert len(img.getexif()) == 0
        assert "icc_profile" not in img.info and "exif" not in img.info
        assert img.size == (200, 300)  # orientation 6 applied before EXIF was dropped


def test_photo_sent_to_claude_has_no_exif(client, fake):
    post_photo(client, jpeg_bytes((300, 200), exif=gps_exif()))
    import base64

    sent = base64.standard_b64decode(fake.calls[0]["messages"][0]["content"][0]["source"]["data"])
    assert b"Exif" not in sent and b"PhoneMaker" not in sent
    with Image.open(io.BytesIO(sent)) as img:
        assert len(img.getexif()) == 0


def test_photo_is_downscaled_to_1568():
    out = validate_and_sanitize(jpeg_bytes((3000, 2000)))
    assert (out.width, out.height) == (MAX_SIDE_PX, 1045)
    small = validate_and_sanitize(jpeg_bytes((800, 600)))
    assert (small.width, small.height) == (800, 600)


def test_photo_is_never_written_to_disk(client):
    """Audit hook: no file is opened for writing while a >1 MB photo is processed.

    Starlette's default form parser would spool such a part to a temporary file; ours must not.
    """
    import random

    rnd = random.Random(7)
    img = Image.frombytes("RGB", (900, 900), bytes(rnd.getrandbits(8) for _ in range(900 * 900 * 3)))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    photo = buf.getvalue()
    assert len(photo) > 1024 * 1024

    writes: list[str] = []
    active = {"on": False}
    write_flags = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND

    def hook(event: str, args: tuple) -> None:
        if not active["on"] or event != "open":
            return
        path, mode, flags = (tuple(args) + (None, None, None))[:3]
        if isinstance(mode, str) and any(c in mode for c in "wax+"):
            writes.append(f"{path} {mode}")
        elif mode is None and isinstance(flags, int) and flags & write_flags:
            writes.append(f"{path} flags={flags}")

    sys.addaudithook(hook)
    active["on"] = True
    try:
        r = post_photo(client, photo, ctype="image/png")
    finally:
        active["on"] = False
    assert r.status_code == 200, r.text
    assert writes == []


def test_photo_bytes_are_not_logged(client, fake, caplog):
    exif_photo = jpeg_bytes(exif=gps_exif())
    caplog.set_level("DEBUG")
    fake.set_response("broken", stop_reason="end_turn")
    post_photo(client, exif_photo)
    fake.set_response(GOOD_AI)
    post_photo(client, exif_photo)
    assert "PhoneMaker" not in caplog.text  # Pillow's EXIF debug log is silenced too (photo_image)
    text = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("aryknet"))
    assert "photo_ai" in text  # we do log the outcome...
    assert "PhoneMaker" not in text and "/9j/" not in text and "Лоток" not in text  # ...but no image or output


def test_endpoint_location_in_almaly(client):
    """Architecture §18.7: a point in the Almaly district is tied to an Almaly aryk; in_pilot is false."""
    r = post_photo(client, jpeg_bytes(), extra={"lat": "43.2528", "lon": "76.9160"})
    assert r.status_code == 200, r.text
    loc = r.json()["location"]
    assert loc["area"] == "almaly" and loc["in_area"] is True and loc["in_pilot"] is False
    assert loc["street"] == "Толе би" and loc["edge_id"].startswith("a_n")


def test_openapi_marks_in_pilot_deprecated(client):
    schema = client.get("/openapi.json").json()["components"]["schemas"]["PhotoLocation"]
    assert schema["properties"]["in_pilot"].get("deprecated") is True
    assert {"area", "in_area"} <= set(schema["required"])
