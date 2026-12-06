"""Engine invariants and toy-graph scenarios (architecture §6.1-6.2)."""

from __future__ import annotations

import copy
import json
import math

import pytest

from app import graph_engine as ge
from app.paths import PARAMS_FILE, TOY_GRAPH_FILE

TOL = 1e-6


@pytest.fixture(scope="module")
def params():
    return json.loads(PARAMS_FILE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def toy_geojson():
    return json.loads(TOY_GRAPH_FILE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def toy(toy_geojson):
    return ge.load_graph(toy_geojson)


INPUTS = [
    {"rain_mm_h": 0, "duration_min": 30, "clog": {}},
    {"rain_mm_h": 10, "duration_min": 30, "clog": {}},
    {"rain_mm_h": 35, "duration_min": 30, "clog": {}},
    {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n001_n002_L": 1.0}},
    {"rain_mm_h": 20, "duration_min": 30, "clog": {"a_n001_n002_L": 1.0, "a_n002_n004_R": 0.8}},
    {"rain_mm_h": 60, "duration_min": 90, "clog": {"a_n004_n006_L": 1.0, "a_n001_n003_R": 0.3}},
    {"rain_mm_h": 200, "duration_min": 1440, "clog": {aid: 1.0 for aid in [
        "a_n001_n002_L", "a_n001_n002_R", "a_n001_n003_R", "a_n002_n004_R",
        "a_n004_n005_R", "a_n004_n006_L", "a_n004_n006_R"]}},
]


def check_invariants(graph: ge.Graph, res: dict, inlet: float = 0.4) -> None:
    nodes = res["nodes"]
    q = sum(n["q_local_lps"] for n in nodes.values())
    col = sum(n["to_collector_lps"] for n in nodes.values())
    pond = sum(n["ponded_lps"] for n in nodes.values())
    assert abs(q - col - pond) <= TOL
    assert abs(res["totals"]["balance_error_lps"]) <= TOL
    for nid, n in nodes.items():
        for key, val in n.items():
            assert val >= -TOL, (nid, key, val)
            assert math.isfinite(val)
        if not graph.nodes[nid].is_outlet:
            assert n["to_collector_lps"] == 0
        if graph.nodes[nid].surface_to is not None:
            assert n["ponded_lps"] == 0
    for eid, e in res["edges"].items():
        assert -TOL <= e["flow_lps"] <= e["capacity_lps"] + TOL, eid
        assert e["capacity_lps"] >= 0
        assert e["load"] >= 0
    # Per-node balance: aryk water = outgoing aryks + collector + spill; street water = spill + not intercepted.
    for nid in graph.node_order:
        n = nodes[nid]
        out_flow = sum(res["edges"][eid]["flow_lps"] for eid in graph.out_edges[nid])
        aryk = n["q_local_lps"] + n["aryk_in_lps"] + inlet * n["surface_in_lps"]
        assert abs(aryk - out_flow - n["to_collector_lps"] - n["spill_lps"]) <= TOL, nid
        assert abs(n["surface_out_lps"] - n["spill_lps"] - (1 - inlet) * n["surface_in_lps"]) <= TOL, nid


@pytest.mark.parametrize("inp", INPUTS)
def test_invariants(toy, params, inp):
    res = ge.run(toy, params, inp)
    check_invariants(toy, res, params["runtime"]["inlet_fraction"])


@pytest.mark.parametrize("inp", INPUTS)
def test_deterministic(toy, params, inp):
    a = ge.run(toy, params, inp)
    b = ge.run(toy, params, copy.deepcopy(inp))
    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def test_zero_rain_is_dry(toy, params):
    res = ge.run(toy, params, {"rain_mm_h": 0, "duration_min": 30, "clog": {}})
    assert res["zones"] == []
    assert res["surface_links"] == []
    assert res["recommendations"] == []
    assert all(e["flow_lps"] == 0 for e in res["edges"].values())


def test_clean_10_has_no_zones(toy, params):
    res = ge.run(toy, params, {"rain_mm_h": 10, "duration_min": 30, "clog": {}})
    assert res["zones"] == []
    assert res["recommendations"] == []


def test_node_without_outgoing_aryks_spills_everything(toy, params):
    # n003 has no outgoing aryks (pedestrian street): all its water goes to the street.
    res = ge.simulate(toy, params, {"rain_mm_h": 35, "duration_min": 30, "clog": {}})
    n = res["nodes"]["n003"]
    assert toy.out_edges["n003"] == []
    assert n["spill_lps"] == pytest.approx(n["q_local_lps"] + n["aryk_in_lps"])
    link = next(link for link in res["surface_links"] if link["from"] == "n003")
    assert link["to"] == "n004" and link["street_id"] == "s_n003_n004"


def test_full_clog_k1_blocks_edge(toy, params):
    res = ge.simulate(toy, params, {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n001_n002_L": 1.0}})
    e = res["edges"]["a_n001_n002_L"]
    assert e["capacity_lps"] == 0 and e["flow_lps"] == 0 and e["k_clog"] == 1.0
    # Capacity 0 => load 1 only if the node spills; n001 still drains through its other aryks.
    assert res["nodes"]["n001"]["spill_lps"] == 0
    assert e["load"] == 0


def test_all_clogged_load_is_one_when_spilling(toy, params):
    clog = {aid: 1.0 for aid in toy.aryks}
    res = ge.simulate(toy, params, {"rain_mm_h": 35, "duration_min": 30, "clog": clog})
    for eid, e in res["edges"].items():
        assert e["flow_lps"] == 0
        assert e["load"] == 1.0
    # Only the outlet collector carries water.
    assert res["totals"]["to_collector_m3"] > 0


def test_outlet_overload(toy, params):
    res = ge.run(toy, params, {"rain_mm_h": 60, "duration_min": 90, "clog": {}})
    out = res["nodes"]["n006"]
    assert out["to_collector_lps"] == pytest.approx(150.0)  # outlet_capacity_lps of the toy outlet
    assert out["spill_lps"] > 0
    zone = next(z for z in res["zones"] if z["node_id"] == "n006")
    assert zone["kind"] == "outlet" and zone["level"] == 3
    sink = next(z for z in res["zones"] if z["node_id"] == "n005")
    assert sink["kind"] == "sink"


def test_zone_levels_and_order(toy, params):
    res = ge.run(toy, params, {"rain_mm_h": 60, "duration_min": 90, "clog": {}})
    vols = [z["volume_m3"] for z in res["zones"]]
    assert vols == sorted(vols, reverse=True)
    lv = params["runtime"]["zone_levels_m3"]
    for z in res["zones"]:
        expected = 1 + sum(1 for x in lv if z["volume_m3"] >= x)
        assert z["level"] == expected
        assert z["volume_m3"] == pytest.approx(z["inflow_lps"] * 90 * 60 / 1000)


def test_clog_creates_zone_and_clean_recommendation(toy, params):
    inp = {"rain_mm_h": 20, "duration_min": 30, "clog": {"a_n001_n002_L": 1.0, "a_n002_n004_R": 0.8}}
    clean = ge.run(toy, params, {**inp, "clog": {}})
    res = ge.run(toy, params, inp)
    assert {z["node_id"] for z in clean["zones"]} == set()
    assert [z["node_id"] for z in res["zones"]] == ["n006"]
    # Street flow appears below the clogged aryk.
    assert any(link["from"] == "n002" for link in res["surface_links"])
    assert not any(link["from"] == "n002" for link in clean["surface_links"])
    (rec,) = res["recommendations"]
    assert rec["action"] == "clean"
    assert [c["edge_id"] for c in rec["clean_edges"]] == ["a_n002_n004_R"]
    assert rec["clean_reduces_m3"] == pytest.approx(rec["volume_m3"] - rec["volume_clean_m3"])
    assert rec["overloaded_edges"] == [] and rec["gap_nodes"] == []


def test_rebuild_recommendation(toy, params):
    res = ge.run(toy, params, {"rain_mm_h": 60, "duration_min": 90, "clog": {}})
    recs = {r["node_id"]: r for r in res["recommendations"]}
    assert set(recs) == {z["node_id"] for z in res["zones"]}
    for r in recs.values():
        assert r["action"] == "rebuild"
        assert r["clean_reduces_m3"] == pytest.approx(0)
        assert r["overloaded_edges"] or r["gap_nodes"]
        assert len(r["overloaded_edges"]) <= params["runtime"]["recommend"]["top_overloaded"]
    assert "n003" in recs["n006"]["gap_nodes"]  # the pedestrian gap feeds the outlet
    assert "n006" not in recs["n006"]["gap_nodes"]  # an outlet is never a "lay an aryk" gap


def test_graph_default_k_clog_is_used(toy_geojson, params):
    gj = copy.deepcopy(toy_geojson)
    for f in gj["features"]:
        if f["properties"]["id"] == "a_n002_n004_R":
            f["properties"]["k_clog"] = 0.8
    g = ge.load_graph(gj)
    res = ge.simulate(g, params, {"rain_mm_h": 20, "duration_min": 30, "clog": {}})
    assert res["edges"]["a_n002_n004_R"]["k_clog"] == 0.8
    # An explicit input overrides the graph value.
    res2 = ge.simulate(g, params, {"rain_mm_h": 20, "duration_min": 30, "clog": {"a_n002_n004_R": 0}})
    assert res2["edges"]["a_n002_n004_R"]["k_clog"] == 0


@pytest.mark.parametrize(
    "inp",
    [
        {"rain_mm_h": 35, "duration_min": 30, "clog": {"nope": 0.5}},
        {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n001_n002_L": 1.5}},
        {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n001_n002_L": -0.1}},
        {"rain_mm_h": -1, "duration_min": 30, "clog": {}},
        {"rain_mm_h": 35, "duration_min": 0, "clog": {}},
        {"duration_min": 30},
    ],
)
def test_invalid_input(toy, params, inp):
    with pytest.raises(ge.EngineInputError):
        ge.simulate(toy, params, inp)


def test_load_graph_rejects_cycles(toy_geojson):
    gj = copy.deepcopy(toy_geojson)
    for f in gj["features"]:
        if f["properties"]["id"] == "a_n002_n004_R":
            f["properties"]["from"], f["properties"]["to"] = "n004", "n002"
    with pytest.raises(ValueError):
        ge.load_graph(gj)


def test_output_shape(toy, params):
    res = ge.run(toy, params, {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n001_n002_L": 0.5}})
    assert set(res) == {"model_version", "input", "edges", "nodes", "surface_links", "zones", "totals",
                        "recommendations"}
    assert res["model_version"] == ge.MODEL_VERSION
    assert res["input"] == {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n001_n002_L": 0.5}}
    assert set(res["edges"]) == set(toy.aryks)
    assert set(res["nodes"]) == set(toy.nodes)
    assert set(next(iter(res["edges"].values()))) == {"flow_lps", "capacity_lps", "load", "k_clog"}
    assert set(next(iter(res["nodes"].values()))) == {
        "q_local_lps", "aryk_in_lps", "surface_in_lps", "spill_lps", "surface_out_lps", "ponded_lps",
        "to_collector_lps"}
    assert set(res["totals"]) == {"runoff_m3", "to_collector_m3", "ponded_m3", "balance_error_lps"}
    froms = [link["from"] for link in res["surface_links"]]
    assert froms == sorted(froms)
    assert all(link["flow_lps"] > 0 for link in res["surface_links"])


# -- contract clarifications (docs/model_card.md, "Как читать поля результата")


def test_zone_thresholds_are_inclusive(toy, params):
    inp = {"rain_mm_h": 60, "duration_min": 90, "clog": {}}
    z0 = ge.run(toy, params, inp)["zones"][0]
    v = z0["volume_m3"]
    p = copy.deepcopy(params)
    p["runtime"]["zone_min_volume_m3"] = v
    p["runtime"]["zone_levels_m3"] = [v, v * 10]
    (z,) = [z for z in ge.simulate(toy, p, inp)["zones"] if z["node_id"] == z0["node_id"]]
    assert z["level"] == 2  # volume exactly on a threshold counts as reaching it
    assert z["inflow_lps"] == ge.simulate(toy, p, inp)["nodes"][z0["node_id"]]["ponded_lps"]


def test_ancestors_include_target(toy, params):
    clean = ge.simulate(toy, params, {"rain_mm_h": 60, "duration_min": 90, "clog": {}})
    anc = ge._ancestors(toy, clean, "n006")
    assert "n006" in anc and anc[-1] == "n006"  # sorted by order; the zone itself is the lowest
    assert ge._ancestors(toy, clean, "n001") == ["n001"]  # no upstream: only the node itself


def test_street_id_is_null_without_street_feature(toy_geojson, params):
    gj = copy.deepcopy(toy_geojson)
    gj["features"] = [f for f in gj["features"] if f["properties"]["kind"] != "street"]
    res = ge.simulate(ge.load_graph(gj), params, {"rain_mm_h": 60, "duration_min": 90, "clog": {}})
    assert res["surface_links"]
    assert all(link["street_id"] is None for link in res["surface_links"])


def test_clean_reduces_can_be_negative_on_pilot(params):
    """Cleaning upstream aryks can send more water to a zone: clean_reduces_m3 < 0 is a valid output."""
    from app.paths import GRAPH_FILE

    pilot = ge.load_graph_file(GRAPH_FILE)
    clog = {"a_n015_n014_R": 1.0, "a_n028_n027_L": 0.9, "a_n015_n014_L": 0.9, "a_n017_n018_R": 1.0,
            "a_n029_n028_R": 0.5, "a_n011_n010_R": 0.9, "a_n017_n018_L": 0.5}
    res = ge.run(pilot, params, {"rain_mm_h": 60, "duration_min": 60, "clog": clog})
    rec = {r["node_id"]: r for r in res["recommendations"]}["n024"]
    assert rec["action"] == "rebuild"
    assert rec["clean_reduces_m3"] < 0
    assert rec["clean_reduces_m3"] == pytest.approx(rec["volume_m3"] - rec["volume_clean_m3"])
