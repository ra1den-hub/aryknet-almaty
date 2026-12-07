"""Area registry and file layout (architecture §18.3)."""

from __future__ import annotations

import json

import pytest

from app import golden, paths


def test_pilot_files_live_in_their_area_folder():
    for name in ("aryk_graph.geojson", "streets.geojson", "buildings.geojson", "scenarios.json"):
        assert (paths.AREAS_DIR / "pilot" / name).is_file()
        assert not (paths.DATA_DIR / name).exists(), f"stale copy of {name} in data/"
    assert paths.GRAPH_FILE == paths.area_file("pilot", "aryk_graph.geojson")


def test_registry_order_and_default():
    ids = paths.area_ids()
    assert ids[0] == "pilot" == paths.default_area()
    assert "pilot" in paths.built_area_ids()
    assert "strict" in ids and not paths.is_built("strict")  # a frame without a graph


@pytest.mark.parametrize("bad", ["", "../pilot", "pilot/..", "PILOT", "/etc", "almaty", "pilot\x00"])
def test_area_file_refuses_unknown_ids(bad):
    with pytest.raises(paths.UnknownArea):
        paths.area_file(bad, "aryk_graph.geojson")


def test_area_file_refuses_unknown_names():
    with pytest.raises(ValueError):
        paths.area_file("pilot", "../model_params.json")


def test_golden_fails_without_pilot_graph(monkeypatch, tmp_path):
    """A missing area file is an error, never a silent golden without the pilot."""
    monkeypatch.setattr(golden, "GRAPH_FILE", tmp_path / "missing.geojson")
    with pytest.raises(SystemExit, match="missing pilot data file"):
        golden.build_cases()


def test_every_built_area_has_scenarios():
    for area in paths.built_area_ids():
        scenarios = json.loads(paths.area_file(area, "scenarios.json").read_text(encoding="utf-8"))
        assert [s["id"] for s in scenarios][:2] == ["clean_10", "clean_35"]


# ------------------------------------------------------------------ API: area parameter (architecture §18.7)

from fastapi.testclient import TestClient  # noqa: E402

from app import graph_engine as ge  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="module")
def runtime_params():
    return json.loads(paths.PARAMS_FILE.read_text(encoding="utf-8"))


def _area_json(area: str, name: str):
    return json.loads(paths.area_file(area, name).read_text(encoding="utf-8"))


def test_health_lists_built_areas(client):
    body = client.get("/health").json()
    assert body["area"] == "pilot"
    assert body["areas"] == ["pilot", "almaly"]  # areas.json order; "strict" has no graph


def test_graph_state_per_area(client):
    default = client.get("/graph-state").json()
    assert default["graph"] == _area_json("pilot", "aryk_graph.geojson")
    r = client.get("/graph-state", params={"area": "almaly"})
    assert r.status_code == 200
    body = r.json()
    assert body["graph"] == _area_json("almaly", "aryk_graph.geojson")
    assert body["scenarios"] == _area_json("almaly", "scenarios.json")
    assert body["params"] == default["params"]


@pytest.mark.parametrize("bad", ["strict", "almaty", "../pilot", "PILOT", "a" * 33, "", "pilot/aryk_graph"])
def test_graph_state_unknown_area_is_422(client, bad):
    r = client.get("/graph-state", params={"area": bad})
    assert r.status_code == 422
    assert "aryk_graph" not in json.dumps(r.json()).replace("pilot/aryk_graph", "")  # no file content leaks


def test_simulate_default_area_is_pilot(client, runtime_params):
    body = {"rain_mm_h": 35, "duration_min": 30, "clog": {}}
    expected = ge.run(ge.load_graph_file(paths.GRAPH_FILE), runtime_params, body)
    for req in (body, {**body, "area": None}, {**body, "area": "pilot"}):
        r = client.post("/simulate", json=req)
        assert r.status_code == 200, r.text
        assert r.json() == json.loads(json.dumps(expected))


@pytest.mark.parametrize("sid", ["clean_10", "clog_south_35", "clean_60"])
def test_simulate_almaly_matches_engine(client, runtime_params, sid):
    sc = {s["id"]: s for s in _area_json("almaly", "scenarios.json")}[sid]
    body = {"rain_mm_h": sc["rain_mm_h"], "duration_min": sc["duration_min"], "clog": sc["clog"]}
    r = client.post("/simulate", json={**body, "area": "almaly"})
    assert r.status_code == 200, r.text
    graph = ge.load_graph_file(paths.area_file("almaly", "aryk_graph.geojson"))
    assert r.json() == json.loads(json.dumps(ge.run(graph, runtime_params, body)))


@pytest.mark.parametrize("bad", ["strict", "nope", "../almaly", "Almaly", 1, True, ["almaly"], {"id": "almaly"}])
def test_simulate_unknown_area_is_422(client, bad):
    r = client.post("/simulate", json={"rain_mm_h": 35, "duration_min": 30, "clog": {}, "area": bad})
    assert r.status_code == 422
    assert r.json()["detail"][0]["loc"][:2] == ["body", "area"]


def test_simulate_edge_of_another_area_is_422(client):
    pilot = ge.load_graph_file(paths.GRAPH_FILE)
    almaly = ge.load_graph_file(paths.area_file("almaly", "aryk_graph.geojson"))
    only_pilot = sorted(set(pilot.aryks) - set(almaly.aryks))[0]
    only_almaly = sorted(set(almaly.aryks) - set(pilot.aryks))[0]
    r = client.post("/simulate", json={"rain_mm_h": 35, "duration_min": 30, "clog": {only_pilot: 0.5},
                                       "area": "almaly"})
    assert r.status_code == 422 and r.json()["detail"][0]["loc"] == ["body", "clog", only_pilot]
    r = client.post("/simulate", json={"rain_mm_h": 35, "duration_min": 30, "clog": {only_almaly: 0.5}})
    assert r.status_code == 422 and r.json()["detail"][0]["loc"] == ["body", "clog", only_almaly]
    r = client.post("/simulate", json={"rain_mm_h": 35, "duration_min": 30, "clog": {only_almaly: 0.5},
                                       "area": "almaly"})
    assert r.status_code == 200


def test_area_never_becomes_a_path(monkeypatch):
    """The API resolves areas only through areas.json ids; a request value is never joined to a path."""
    import app.main as main

    opened: list[str] = []
    real = main.area_file
    monkeypatch.setattr(main, "area_file", lambda a, n: opened.append(a) or real(a, n))
    main.state.cache_clear()
    try:
        with TestClient(app) as c:
            c.post("/simulate", json={"rain_mm_h": 1, "duration_min": 1, "clog": {}, "area": "nope"})
            c.get("/graph-state", params={"area": "almaly"})
    finally:
        main.state.cache_clear()
    assert set(opened) <= set(paths.area_ids()) and "nope" not in opened


# ------------------------------------------------------------------ photo attachment over all areas

from app.photo_rules import ArykIndex, locate_in_areas  # noqa: E402


@pytest.fixture(scope="module")
def indexes():
    return [(a, ArykIndex(_area_json(a, "aryk_graph.geojson"))) for a in paths.built_area_ids()]


def test_photo_in_pilot(indexes):
    loc = locate_in_areas(indexes, 43.2456, 76.9481)
    assert loc["area"] == "pilot" and loc["in_area"] is True and loc["in_pilot"] is True
    assert loc["edge_id"] == "a_n008_n014_R"


def test_photo_in_almaly(indexes):
    loc = locate_in_areas(indexes, 43.2528, 76.9160)  # Толе би near the Есентай bridge
    assert loc["area"] == "almaly" and loc["in_area"] is True and loc["in_pilot"] is False
    assert loc["street"] == "Толе би" and loc["distance_m"] <= 40
    almaly = dict(indexes)["almaly"]
    assert loc["edge_id"] in {a.edge_id for a in almaly._aryks}


def test_photo_on_nazarbayev_shared_border(indexes):
    # East side: only the pilot frame; west side: only Almaly.
    assert locate_in_areas(indexes, 43.2470, 76.94785)["area"] == "pilot"
    assert locate_in_areas(indexes, 43.2470, 76.94755)["area"] == "almaly"
    # The west aryk of Nazarbayev is in both graphs at the same place: equal distance -> the pilot wins.
    pilot, almaly = dict(indexes)["pilot"].attach(43.2470, 76.94769), dict(indexes)["almaly"].attach(43.2470, 76.94769)
    assert pilot and almaly and round(pilot[1], 1) == round(almaly[1], 1)
    loc = locate_in_areas(indexes, 43.2470, 76.94769)
    assert loc["area"] == "pilot" and loc["edge_id"] == pilot[0].edge_id


def test_photo_tie_goes_to_the_first_area(indexes):
    pilot = dict(indexes)["pilot"]
    assert locate_in_areas([("a", pilot), ("b", pilot)], 43.2456, 76.9481)["area"] == "a"
    assert locate_in_areas([("b", pilot), ("a", pilot)], 43.2456, 76.9481)["area"] == "b"


def test_photo_outside_every_area(indexes):
    for lat, lon in ((43.2384, 76.9240), (43.2200, 76.8500), (43.2800, 76.9500)):
        assert locate_in_areas(indexes, lat, lon) == {"area": None, "in_area": False, "in_pilot": False,
                                                      "edge_id": None, "street": None, "distance_m": None}
