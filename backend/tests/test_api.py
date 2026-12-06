"""HTTP contract (architecture §6.3, §7)."""

from __future__ import annotations

import json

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
    assert r.json() == {"status": "ok", "model_version": ge.MODEL_VERSION, "area": "pilot"}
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


@pytest.mark.parametrize("path,detail", [("/analyze-photo", "TODO этап 2: YOLO → k_clog"),
                                         ("/chat", "TODO этап 2: Claude tool use")])
def test_stage_two_stubs(client, path, detail):
    r = client.post(path, json={"message": "привет"})
    assert r.status_code == 501
    assert r.json() == {"detail": detail, "stage": 2}
    r = client.post(path, files={"file": ("a.jpg", b"\xff\xd8\xff", "image/jpeg")})
    assert r.status_code == 501


def test_stubs_do_not_read_body():
    # The handlers take no parameters, so FastAPI never parses or stores the request body.
    from app import main

    for fn in (main.analyze_photo, main.chat):
        assert fn.__code__.co_argcount == 0


def test_cors_allowed_origin(client):
    r = client.options("/simulate", headers={"Origin": ORIGIN, "Access-Control-Request-Method": "POST",
                                             "Access-Control-Request-Headers": "content-type"})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert "access-control-allow-credentials" not in r.headers
    r = client.get("/health", headers={"Origin": "http://127.0.0.1:5173"})
    assert r.headers["access-control-allow-origin"] == "http://127.0.0.1:5173"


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
