"""HTTP contract (architecture §6.3, §7)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import graph_engine as ge
from app.main import app
from app.paths import GRAPH_FILE, PARAMS_FILE, SCENARIOS_FILE

ORIGIN = "http://localhost:5173"


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="module")
def scenarios():
    return {s["id"]: s for s in json.loads(SCENARIOS_FILE.read_text(encoding="utf-8"))}


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "model_version": ge.MODEL_VERSION, "area": "pilot",
                        "areas": ["pilot", "almaly"]}
    assert r.headers["x-content-type-options"] == "nosniff"


def test_graph_state_returns_data_files(client):
    r = client.get("/graph-state")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"graph", "params", "scenarios"}
    assert body["graph"] == json.loads(GRAPH_FILE.read_text(encoding="utf-8"))
    assert body["params"] == json.loads(PARAMS_FILE.read_text(encoding="utf-8"))
    assert body["scenarios"] == json.loads(SCENARIOS_FILE.read_text(encoding="utf-8"))


@pytest.mark.parametrize("sid", ["clean_10", "clean_35", "clog_south_35", "clean_60"])
def test_simulate_matches_engine(client, scenarios, sid):
    sc = scenarios[sid]
    body = {"rain_mm_h": sc["rain_mm_h"], "duration_min": sc["duration_min"], "clog": sc["clog"]}
    r = client.post("/simulate", json=body)
    assert r.status_code == 200, r.text
    expected = ge.run(ge.load_graph_file(GRAPH_FILE), json.loads(PARAMS_FILE.read_text(encoding="utf-8")), body)
    got = r.json()
    assert set(got) == {"model_version", "input", "edges", "nodes", "surface_links", "zones", "totals",
                        "recommendations"}
    assert got == json.loads(json.dumps(expected))


def test_simulate_clog_scenario_shape(client, scenarios):
    sc = scenarios["clog_south_35"]
    r = client.post("/simulate", json={"rain_mm_h": 35, "duration_min": 30, "clog": sc["clog"]})
    got = r.json()
    link = got["surface_links"][0]
    assert set(link) == {"from", "to", "street_id", "flow_lps"}
    zone = got["zones"][0]
    assert set(zone) == {"node_id", "lon", "lat", "label", "kind", "inflow_lps", "volume_m3", "level"}
    rec = got["recommendations"][0]
    assert rec["action"] == "clean" and rec["clean_edges"][0]["edge_id"] in sc["clog"]


def test_simulate_clog_defaults_to_empty(client):
    r = client.post("/simulate", json={"rain_mm_h": 10, "duration_min": 30})
    assert r.status_code == 200
    assert r.json()["input"]["clog"] == {}


@pytest.mark.parametrize(
    "body",
    [
        {"rain_mm_h": -1, "duration_min": 30},
        {"rain_mm_h": 200.01, "duration_min": 30},
        {"rain_mm_h": 35, "duration_min": 0},
        {"rain_mm_h": 35, "duration_min": 1441},
        {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n008_n014_R": 1.5}},
        {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n008_n014_R": -0.1}},
        {"rain_mm_h": 35, "duration_min": 30, "clog": {"nope": 0.5}},
        {"rain_mm_h": 35, "duration_min": 30, "clog": {"": 0.5}},
        {"rain_mm_h": 35, "duration_min": 30, "extra": 1},
        {"rain_mm_h": "много", "duration_min": 30},
        {"duration_min": 30},
        {"rain_mm_h": 35},
        {"rain_mm_h": 35, "duration_min": 30, "clog": [1, 2]},
    ],
)
def test_simulate_rejects_invalid(client, body):
    r = client.post("/simulate", json=body)
    assert r.status_code == 422, r.text
    assert "detail" in r.json()


def test_simulate_unknown_edge_detail(client):
    r = client.post("/simulate", json={"rain_mm_h": 35, "duration_min": 30, "clog": {"a_x_y_L": 0.5}})
    assert r.status_code == 422
    (err,) = r.json()["detail"]
    assert err["loc"] == ["body", "clog", "a_x_y_L"]
    assert err["msg"] == "unknown edge id"


def test_simulate_rejects_nan(client):
    r = client.post("/simulate", content='{"rain_mm_h": NaN, "duration_min": 30}',
                    headers={"Content-Type": "application/json"})
    assert r.status_code == 422


def test_simulate_boundaries_accepted(client):
    for body in ({"rain_mm_h": 0, "duration_min": 1}, {"rain_mm_h": 200, "duration_min": 1440}):
        assert client.post("/simulate", json=body).status_code == 200


def test_body_size_limit(client):
    big = {"rain_mm_h": 35, "duration_min": 30, "clog": {f"edge_{i:06d}": 0.5 for i in range(5000)}}
    r = client.post("/simulate", json=big)
    assert r.status_code == 413


# /analyze-photo is implemented (tests/test_photo.py); /chat stays a stub.
@pytest.mark.parametrize("path,detail", [("/chat", "TODO этап 2: Claude tool use")])
def test_stage_two_stubs(client, path, detail):
    r = client.post(path, json={"message": "привет"})
    assert r.status_code == 501
    assert r.json() == {"detail": detail, "stage": 2}
    r = client.post(path, files={"file": ("a.jpg", b"\xff\xd8\xff", "image/jpeg")})
    assert r.status_code == 501


def test_stubs_do_not_read_body():
    # The handlers take no parameters, so FastAPI never parses or stores the request body.
    from app import main

    assert main.chat.__code__.co_argcount == 0


def test_cors_allowed_origin(client):
    r = client.options("/simulate", headers={"Origin": ORIGIN, "Access-Control-Request-Method": "POST",
                                             "Access-Control-Request-Headers": "content-type"})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert "access-control-allow-credentials" not in r.headers
    r = client.get("/health", headers={"Origin": "http://127.0.0.1:5173"})
    assert r.headers["access-control-allow-origin"] == "http://127.0.0.1:5173"


def test_cors_origins_default_and_parsing():
    from app.main import CORS_ORIGINS, DEFAULT_CORS_ORIGINS, cors_origins

    assert DEFAULT_CORS_ORIGINS == ["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173"]
    if not os.environ.get("ARYKNET_CORS_ORIGINS", "").strip():
        assert CORS_ORIGINS == DEFAULT_CORS_ORIGINS  # e2e (vite preview on 4173) keeps working
    assert cors_origins(None) == cors_origins("") == cors_origins("  ") == DEFAULT_CORS_ORIGINS
    assert cors_origins(" https://Aryk.Example ,http://localhost:8080, https://aryk.example:443,") == [
        "https://aryk.example", "http://localhost:8080"]  # browsers send lowercase, no default port
    assert cors_origins("http://[::1]:5173") == ["http://[::1]:5173"]


@pytest.mark.parametrize("bad", ["*", "https://*.aryk.example", "https://aryk.example/", "https://aryk.example/app",
                                 "aryk.example", "ftp://aryk.example", "https://u:p@aryk.example",
                                 "https://aryk.example:99999", "https://aryk.example?x=1", " , ", "null"])
def test_cors_origins_rejects_malformed(bad):
    from app.main import cors_origins

    with pytest.raises(ValueError, match="ARYKNET_CORS_ORIGINS"):
        cors_origins(bad)


_CORS_ENV_PROBE = """
import json, sys
sys.path.insert(0, sys.argv[1])
from fastapi.testclient import TestClient
from app.main import CORS_ORIGINS, app
out = {"origins": CORS_ORIGINS}
with TestClient(app) as c:
    for origin in ("https://aryk.example", "http://localhost:5173"):
        pre = c.options("/simulate", headers={"Origin": origin, "Access-Control-Request-Method": "POST"})
        photo = c.post("/analyze-photo", headers={"Origin": origin}, files={"consent": (None, "true")})
        out[origin] = [pre.headers.get("access-control-allow-origin"), photo.status_code, photo.json()]
print(json.dumps(out))
"""


def _run_with_cors_env(value: str) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if "ANTHROPIC_API_KEY" not in k}
    env["ARYKNET_CORS_ORIGINS"] = value
    return subprocess.run([sys.executable, "-c", _CORS_ENV_PROBE, str(Path(__file__).resolve().parents[1])],
                          capture_output=True, text=True, timeout=60, env=env, check=False)


def test_cors_origins_from_env_drive_cors_and_the_photo_origin_check():
    proc = _run_with_cors_env("https://aryk.example")
    assert proc.returncode == 0, proc.stderr[-2000:]
    out = json.loads(proc.stdout)
    assert out["origins"] == ["https://aryk.example"]
    allowed, other = out["https://aryk.example"], out["http://localhost:5173"]
    assert allowed[0] == "https://aryk.example"
    assert allowed[1:] == [503, {"detail": "photo_ai_unavailable"}]  # past the Origin check (no key here)
    assert other[0] is None
    assert other[1:] == [403, {"detail": "origin_not_allowed"}]       # the default list is gone


def test_malformed_cors_env_fails_the_start():
    proc = _run_with_cors_env("https://aryk.example/")
    assert proc.returncode != 0
    assert "ARYKNET_CORS_ORIGINS" in proc.stderr


@pytest.mark.parametrize("origin", ["http://evil.example", "http://localhost:3000", "null"])
def test_cors_rejects_other_origins(client, origin):
    r = client.options("/simulate", headers={"Origin": origin, "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in r.headers
    r = client.get("/health", headers={"Origin": origin})
    assert "access-control-allow-origin" not in r.headers


def test_cors_rejects_other_methods(client):
    r = client.options("/simulate", headers={"Origin": ORIGIN, "Access-Control-Request-Method": "DELETE"})
    assert r.status_code == 400


def test_no_secrets_in_code():
    from pathlib import Path

    root = Path(__file__).resolve().parents[1] / "app"
    for f in root.glob("*.py"):
        text = f.read_text(encoding="utf-8")
        assert "sk-ant-" not in text


# ------------------------------------------------------------------ SEC-02, SEC-08, SEC-09


def _chunked(payload: bytes, size: int = 8 * 1024):
    # A generator body makes httpx send Transfer-Encoding: chunked without Content-Length.
    for i in range(0, len(payload), size):
        yield payload[i : i + size]


def test_body_limit_counts_chunked_bytes(client):
    from app.main import MAX_BODY_BYTES

    big = json.dumps({"rain_mm_h": 35, "duration_min": 30,
                      "clog": {f"edge_{i:06d}": 0.5 for i in range(20000)}}).encode()
    assert len(big) > 4 * MAX_BODY_BYTES
    r = client.post("/simulate", content=_chunked(big), headers={"Content-Type": "application/json",
                                                                 "Origin": ORIGIN})
    assert r.status_code == 413
    assert r.json() == {"detail": "request body too large"}
    assert r.headers["access-control-allow-origin"] == ORIGIN  # the frontend can read the 413
    assert r.headers["x-content-type-options"] == "nosniff"


def test_body_limit_allows_small_chunked_body(client):
    body = json.dumps({"rain_mm_h": 35, "duration_min": 30}).encode()
    r = client.post("/simulate", content=_chunked(body, 7), headers={"Content-Type": "application/json"})
    assert r.status_code == 200, r.text


def test_body_limit_exact_boundary(client):
    from app.main import MAX_BODY_BYTES

    head = b'{"rain_mm_h": 35, "duration_min": 30, "clog": {}, "pad": "'
    exact = head + b"x" * (MAX_BODY_BYTES - len(head) - 2) + b'"}'
    assert len(exact) == MAX_BODY_BYTES
    # Exactly at the limit the body is read and validated (extra field -> 422), one byte more -> 413.
    assert client.post("/simulate", content=_chunked(exact), headers={"Content-Type": "application/json"}
                       ).status_code == 422
    over = exact[:-2] + b'x"}'
    assert client.post("/simulate", content=_chunked(over), headers={"Content-Type": "application/json"}
                       ).status_code == 413


def test_body_limit_rejects_bad_content_length(client):
    r = client.post("/simulate", content=b"{}", headers={"Content-Type": "application/json",
                                                         "Content-Length": "abc"})
    assert r.status_code == 413


@pytest.mark.parametrize("path", ["/chat"])
def test_stubs_still_501_with_large_chunked_body(client, path):
    r = client.post(path, content=_chunked(b"\0" * (300 * 1024)),
                    headers={"Content-Type": "application/octet-stream"})
    assert r.status_code == 501
    assert r.json()["stage"] == 2


def test_validation_error_input_is_truncated(client):
    from app.main import MAX_ECHO_CHARS

    r = client.post("/simulate", json={"rain_mm_h": 35, "duration_min": 30, "pad": "x" * 60_000})
    assert r.status_code == 422
    assert len(r.content) < 1024
    (err,) = r.json()["detail"]
    assert err["loc"] == ["body", "pad"] and err["type"] == "extra_forbidden"
    assert err["input"] == "x" * MAX_ECHO_CHARS + "…"


def test_validation_error_long_key_and_many_errors_are_capped(client):
    from app.main import MAX_ERRORS

    clog = {f"k{i}": 5 for i in range(400)}
    clog["y" * 5000] = 0.5
    r = client.post("/simulate", json={"rain_mm_h": 35, "duration_min": 30, "clog": clog})
    assert r.status_code == 422
    assert len(r.json()["detail"]) == MAX_ERRORS
    assert len(r.content) < 4096


def test_validation_error_short_input_unchanged(client):
    r = client.post("/simulate", json={"rain_mm_h": 500, "duration_min": 30})
    (err,) = r.json()["detail"]
    assert err["loc"] == ["body", "rain_mm_h"] and err["input"] == 500


@pytest.mark.parametrize(
    "body,field",
    [
        ({"rain_mm_h": True, "duration_min": 30}, "rain_mm_h"),
        ({"rain_mm_h": "35", "duration_min": 30}, "rain_mm_h"),
        ({"rain_mm_h": 35, "duration_min": "30"}, "duration_min"),
        ({"rain_mm_h": 35, "duration_min": False}, "duration_min"),
        ({"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n008_n014_R": "0.5"}}, "clog"),
        ({"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n008_n014_R": True}}, "clog"),
        ({"rain_mm_h": None, "duration_min": 30}, "rain_mm_h"),
    ],
)
def test_simulate_numbers_are_strict(client, body, field):
    r = client.post("/simulate", json=body)
    assert r.status_code == 422, r.text
    (err,) = r.json()["detail"]
    assert err["loc"][1] == field


def test_simulate_accepts_int_and_float_numbers(client):
    for body in ({"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n008_n014_R": 1}},
                 {"rain_mm_h": 35.5, "duration_min": 30.0, "clog": {"a_n008_n014_R": 0.25}}):
        r = client.post("/simulate", json=body)
        assert r.status_code == 200, r.text
        assert r.json()["input"]["rain_mm_h"] == body["rain_mm_h"]


@pytest.mark.parametrize("value,expected", [(None, True), ("1", True), ("true", True), (" 0 ", False),
                                            ("false", False), ("off", False)])
def test_docs_flag_values(value, expected):
    from app.main import docs_enabled

    assert docs_enabled(value) is expected


def test_docs_flag_rejects_garbage():
    from app.main import docs_enabled

    with pytest.raises(ValueError):
        docs_enabled("maybe")


def test_docs_served_by_default(client):
    assert client.get("/openapi.json").status_code == 200
    assert client.get("/docs").status_code == 200


def test_docs_disabled_by_env():
    # A fresh interpreter: DOCS is read once at import time.
    code = ("from fastapi.testclient import TestClient; from app.main import app; c = TestClient(app); "
            "print(c.get('/docs').status_code, c.get('/redoc').status_code, c.get('/openapi.json').status_code, "
            "c.get('/health').status_code)")
    env = {**os.environ, "ARYKNET_DOCS": "0"}
    out = subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).resolve().parents[1], env=env,
                         capture_output=True, text=True, timeout=60, check=True)
    assert out.stdout.split() == ["404", "404", "404", "200"]
