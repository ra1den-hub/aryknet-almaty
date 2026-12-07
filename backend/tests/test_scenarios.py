"""Expected model behaviour on the pilot graph (architecture §6.4) and scenario file integrity."""

from __future__ import annotations

import json

import pytest

from app import graph_engine as ge
from app.paths import GRAPH_FILE, PARAMS_FILE, SCENARIOS_FILE

TOL = 1e-6


@pytest.fixture(scope="module")
def params():
    return json.loads(PARAMS_FILE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def pilot():
    return ge.load_graph_file(GRAPH_FILE)


@pytest.fixture(scope="module")
def scenarios():
    return {s["id"]: s for s in json.loads(SCENARIOS_FILE.read_text(encoding="utf-8"))}


def run(pilot, params, sc):
    return ge.run(pilot, params, {"rain_mm_h": sc["rain_mm_h"], "duration_min": sc["duration_min"], "clog": sc["clog"]})


def test_scenarios_file(scenarios, pilot, params):
    assert {"clean_10", "clean_35", "clog_south_35", "clean_60"} <= set(scenarios)
    for sid, sc in scenarios.items():
        assert sc["title_key"] == f"scenario.{sid}"
        assert set(sc["clog"]) <= set(pilot.aryks)
        assert all(0 <= k <= 1 for k in sc["clog"].values())
    assert sorted({s["rain_mm_h"] for s in scenarios.values()}) == params["runtime"]["rain_presets_mm_h"]
    clog = scenarios["clog_south_35"]["clog"]
    assert len(clog) == 1 and list(clog.values()) == [0.9]
    focus = scenarios["clog_south_35"]["focus"]
    assert focus["edge_id"] in clog and focus["zone_node_id"] in pilot.nodes


@pytest.mark.parametrize("sid", ["clean_10", "clean_35", "clog_south_35", "clean_60"])
def test_invariants_on_pilot(pilot, params, scenarios, sid):
    res = run(pilot, params, scenarios[sid])
    assert abs(res["totals"]["balance_error_lps"]) <= TOL
    for e in res["edges"].values():
        assert -TOL <= e["flow_lps"] <= e["capacity_lps"] + TOL
    for n in res["nodes"].values():
        assert all(v >= -TOL for v in n.values())


def test_clean_10_no_zones(pilot, params, scenarios):
    res = run(pilot, params, scenarios["clean_10"])
    assert res["zones"] == []


def test_clean_35_no_zones(pilot, params, scenarios):
    # Target is 0 zones; ≤ 1 zone of level 1 would be tolerated only with a note in model_card.
    res = run(pilot, params, scenarios["clean_35"])
    assert res["zones"] == []


def test_clog_south_35_cascade(pilot, params, scenarios):
    sc = scenarios["clog_south_35"]
    (edge_id,) = sc["clog"]
    edge = pilot.aryks[edge_id]
    clean = run(pilot, params, scenarios["clean_35"])
    res = run(pilot, params, sc)
    # street flow appears below the clogged aryk ...
    new_links = [link for link in res["surface_links"] if link["flow_lps"] > 0]
    assert any(link["from"] == edge.from_node for link in new_links)
    assert len(new_links) >= 3  # visible cascade down the slope
    assert all(link["flow_lps"] >= params["runtime"]["street_flow_min_lps"] for link in new_links)
    # ... and a zone that the clean network does not have
    clean_zones = {z["node_id"] for z in clean["zones"]}
    new_zones = [z for z in res["zones"] if z["node_id"] not in clean_zones]
    assert new_zones
    assert new_zones[0]["node_id"] == sc["focus"]["zone_node_id"]
    assert pilot.nodes[new_zones[0]["node_id"]].order > pilot.nodes[edge.from_node].order  # below the clog
    # the recommendation is "clean" and points at that very aryk
    rec = next(r for r in res["recommendations"] if r["node_id"] == new_zones[0]["node_id"])
    assert rec["action"] == "clean"
    assert rec["clean_edges"][0]["edge_id"] == edge_id


def test_clean_60_rebuild(pilot, params, scenarios):
    res = run(pilot, params, scenarios["clean_60"])
    assert len(res["zones"]) >= 2
    recs = {r["node_id"]: r for r in res["recommendations"]}
    for z in res["zones"]:
        r = recs[z["node_id"]]
        assert r["action"] == "rebuild"
        assert r["overloaded_edges"] or r["gap_nodes"]
        assert r["clean_edges"] == []


def test_more_rain_never_less_water(pilot, params):
    prev = -1.0
    for rain in (0, 5, 10, 20, 35, 45, 60, 100, 200):
        res = ge.simulate(pilot, params, {"rain_mm_h": rain, "duration_min": 30, "clog": {}})
        assert res["totals"]["ponded_m3"] >= prev - TOL
        prev = res["totals"]["ponded_m3"]


# ------------------------------------------------------------------ Almaly (architecture §18.4)


@pytest.fixture(scope="module")
def almaly():
    from app.paths import area_file

    return ge.load_graph_file(area_file("almaly", "aryk_graph.geojson"))


@pytest.fixture(scope="module")
def almaly_scenarios():
    from app.paths import area_file

    return {s["id"]: s for s in json.loads(area_file("almaly", "scenarios.json").read_text(encoding="utf-8"))}


def street_share(graph, res) -> float:
    return ge.drain_breakdown(graph, res)["share"]["street"]


def test_almaly_scenarios_file(almaly_scenarios, scenarios, almaly):
    assert list(almaly_scenarios) == list(scenarios)  # same ids and order: same buttons and i18n keys
    for sid, sc in almaly_scenarios.items():
        assert sc["title_key"] == f"scenario.{sid}"
        assert set(sc["clog"]) <= set(almaly.aryks)
    clog = almaly_scenarios["clog_south_35"]["clog"]
    assert len(clog) == 1 and list(clog.values()) == [0.9]
    focus = almaly_scenarios["clog_south_35"]["focus"]
    assert focus["edge_id"] in clog and focus["zone_node_id"] in almaly.nodes


def test_almaly_clean_10(almaly, params, almaly_scenarios):
    res = run(almaly, params, almaly_scenarios["clean_10"])
    assert res["zones"] == []
    assert res["totals"]["ponded_m3"] == 0


def test_almaly_clean_35(almaly, params, almaly_scenarios):
    res = run(almaly, params, almaly_scenarios["clean_35"])
    assert len(res["zones"]) <= 3
    assert all(z["level"] < 3 for z in res["zones"])
    assert street_share(almaly, res) <= 0.01


def test_almaly_clog_south_35(almaly, params, almaly_scenarios):
    sc = almaly_scenarios["clog_south_35"]
    (edge_id,) = sc["clog"]
    edge = almaly.aryks[edge_id]
    clean = run(almaly, params, almaly_scenarios["clean_35"])
    res = run(almaly, params, sc)
    # street flow below the clogged aryk, at least two street segments long, every one visible on the map
    links = {link["from"]: link for link in res["surface_links"]}
    chain, cur = [], edge.from_node
    while cur in links:
        chain.append(links[cur])
        cur = links[cur]["to"]
    assert len(chain) >= 2
    assert all(link["flow_lps"] >= params["runtime"]["street_flow_min_lps"] for link in chain)
    clean_zones = {z["node_id"] for z in clean["zones"]}
    new_zones = [z for z in res["zones"] if z["node_id"] not in clean_zones]
    assert [z["node_id"] for z in new_zones] == [sc["focus"]["zone_node_id"]]
    assert chain[-1]["to"] == sc["focus"]["zone_node_id"]
    rec = next(r for r in res["recommendations"] if r["node_id"] == new_zones[0]["node_id"])
    assert rec["action"] == "clean"
    assert rec["clean_edges"][0]["edge_id"] == edge_id


def test_almaly_clean_60(almaly, params, almaly_scenarios):
    res = run(almaly, params, almaly_scenarios["clean_60"])
    assert 5 <= len(res["zones"]) <= 0.15 * len(almaly.nodes)
    assert 0.05 <= street_share(almaly, res) <= 0.40
    recs = {r["node_id"]: r for r in res["recommendations"]}
    for z in res["zones"]:
        r = recs[z["node_id"]]
        assert r["action"] == "rebuild"
        assert r["overloaded_edges"] or r["gap_nodes"]


def test_almaly_more_rain_never_less_water(almaly, params):
    prev = -1.0
    for rain in (0, 10, 20, 35, 45, 60, 100, 200):
        res = ge.simulate(almaly, params, {"rain_mm_h": rain, "duration_min": 30, "clog": {}})
        assert res["totals"]["ponded_m3"] >= prev - TOL
        prev = res["totals"]["ponded_m3"]
