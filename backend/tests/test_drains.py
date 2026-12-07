"""District drains in the engine (architecture §18.4): node inlet_fraction, outlet kinds, runoff breakdown."""

from __future__ import annotations

import copy
import json
import math

import pytest

from app import golden
from app import graph_engine as ge
from app.paths import GOLDEN_ALMALY_FILE, GRAPH_FILE, PARAMS_FILE, TOY_DRAINS_FILE, area_file

TOL = 1e-6


@pytest.fixture(scope="module")
def params():
    return json.loads(PARAMS_FILE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def toy_json():
    return json.loads(TOY_DRAINS_FILE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def toy(toy_json):
    return ge.load_graph(toy_json)


@pytest.fixture(scope="module")
def almaly():
    return ge.load_graph_file(area_file("almaly", "aryk_graph.geojson"))


def check_invariants(graph: ge.Graph, res: dict, runtime_inlet: float) -> None:
    nodes = res["nodes"]
    assert abs(res["totals"]["balance_error_lps"]) <= TOL
    for nid in graph.node_order:
        n, node = nodes[nid], graph.nodes[nid]
        assert all(v >= -TOL and math.isfinite(v) for v in n.values()), nid
        inlet = runtime_inlet if node.inlet_fraction is None else node.inlet_fraction
        out_flow = sum(res["edges"][eid]["flow_lps"] for eid in graph.out_edges[nid])
        aryk = n["q_local_lps"] + n["aryk_in_lps"] + inlet * n["surface_in_lps"]
        assert abs(aryk - out_flow - n["to_collector_lps"] - n["spill_lps"]) <= TOL, nid
        assert abs(n["surface_out_lps"] - n["spill_lps"] - (1 - inlet) * n["surface_in_lps"]) <= TOL, nid
        assert n["to_collector_lps"] <= node.outlet_capacity_lps + TOL
        if node.surface_to is not None:
            assert n["ponded_lps"] == 0
    for e in res["edges"].values():
        assert -TOL <= e["flow_lps"] <= e["capacity_lps"] + TOL


DRAIN_INPUTS = [
    {"rain_mm_h": 0, "duration_min": 30, "clog": {}},
    {"rain_mm_h": 10, "duration_min": 30, "clog": {}},
    {"rain_mm_h": 35, "duration_min": 30, "clog": {"a_n003_n004_L": 1.0}},
    {"rain_mm_h": 60, "duration_min": 90, "clog": {"a_n005_n006_L": 0.8, "a_n003_n005_R": 0.3}},
    {"rain_mm_h": 200, "duration_min": 1440, "clog": {}},
]


@pytest.mark.parametrize("inp", DRAIN_INPUTS)
def test_toy_drains_invariants(toy, params, inp):
    res = ge.run(toy, params, inp)
    check_invariants(toy, res, params["runtime"]["inlet_fraction"])
    bd = ge.drain_breakdown(toy, res)
    m3 = bd["m3"]
    assert m3["river"] + m3["collector"] + m3["boundary"] + m3["street"] == pytest.approx(bd["runoff_m3"], abs=1e-6)
    assert m3["street"] == pytest.approx(m3["street_sink"] + m3["street_boundary"])
    assert m3["street"] == pytest.approx(res["totals"]["ponded_m3"])


def test_river_node_takes_street_flow_and_never_floods(toy, params):
    res = ge.simulate(toy, params, {"rain_mm_h": 200, "duration_min": 60, "clog": {}})
    river = res["nodes"]["n004"]
    assert toy.nodes["n004"].outlet_kind == "river" and toy.nodes["n004"].inlet_fraction == 1
    assert river["surface_in_lps"] > 0  # n002 spills onto the street towards the bridge
    assert river["spill_lps"] == 0 and river["surface_out_lps"] == 0 and river["ponded_lps"] == 0
    assert river["to_collector_lps"] == pytest.approx(
        river["q_local_lps"] + river["aryk_in_lps"] + river["surface_in_lps"])
    assert all(z["node_id"] != "n004" for z in res["zones"])


def test_intermediate_collector_passes_the_excess_down(toy, params):
    res = ge.simulate(toy, params, {"rain_mm_h": 60, "duration_min": 30, "clog": {}})
    col = res["nodes"]["n003"]
    assert toy.nodes["n003"].surface_to == "n005"
    assert col["to_collector_lps"] > 0
    assert col["spill_lps"] > 0 and res["nodes"]["n005"]["surface_in_lps"] == pytest.approx(col["surface_out_lps"])
    assert all(z["node_id"] != "n003" for z in res["zones"])


def test_node_inlet_fraction_overrides_runtime(toy_json, params):
    """n005 has inlet_fraction 0.6; without it the runtime value is used."""
    inp = {"rain_mm_h": 60, "duration_min": 30, "clog": {}}
    with_field = ge.simulate(ge.load_graph(toy_json), params, inp)["nodes"]["n005"]
    gj = copy.deepcopy(toy_json)
    for f in gj["features"]:
        if f["properties"]["id"] == "n005":
            del f["properties"]["inlet_fraction"]
    without = ge.simulate(ge.load_graph(gj), params, inp)["nodes"]["n005"]
    rt = params["runtime"]["inlet_fraction"]
    s_in = with_field["surface_in_lps"]
    assert with_field["surface_out_lps"] == pytest.approx(with_field["spill_lps"] + 0.4 * s_in)
    assert without["surface_out_lps"] == pytest.approx(without["spill_lps"] + (1 - rt) * s_in)


@pytest.mark.parametrize("prop,value", [("inlet_fraction", 1.5), ("inlet_fraction", -0.1),
                                        ("outlet_kind", "lake")])
def test_bad_drain_fields_are_rejected(toy_json, prop, value):
    gj = copy.deepcopy(toy_json)
    gj["features"][2]["properties"][prop] = value
    with pytest.raises(ValueError):
        ge.load_graph(gj)


def test_outlet_kind_needs_is_outlet(toy_json):
    gj = copy.deepcopy(toy_json)
    gj["features"][0]["properties"]["outlet_kind"] = "collector"  # n001 is not an outlet
    with pytest.raises(ValueError):
        ge.load_graph(gj)


def test_assumed_share_of_a_boundary_outlet(toy, params):
    res = ge.simulate(toy, params, {"rain_mm_h": 35, "duration_min": 30, "clog": {}})
    bd = ge.drain_breakdown(toy, res)
    n6, n7 = res["nodes"]["n006"]["to_collector_lps"], res["nodes"]["n007"]["to_collector_lps"]
    assumed6 = n6 * 100 / 250
    col3 = res["nodes"]["n003"]["to_collector_lps"]
    assert bd["m3"]["collector"] == pytest.approx(ge._lps_to_m3(col3 + assumed6, 30))
    assert bd["m3"]["boundary"] == pytest.approx(ge._lps_to_m3(n6 - assumed6 + n7, 30))


def test_pilot_breakdown_is_all_boundary(params):
    pilot = ge.load_graph_file(GRAPH_FILE)
    assert all(n.outlet_kind in (None, "boundary") and n.inlet_fraction is None for n in pilot.nodes.values())
    res = ge.simulate(pilot, params, {"rain_mm_h": 60, "duration_min": 30, "clog": {}})
    bd = ge.drain_breakdown(pilot, res)
    assert bd["m3"]["river"] == 0 and bd["m3"]["collector"] == 0
    assert bd["m3"]["boundary"] == pytest.approx(res["totals"]["to_collector_m3"])


def test_breakdown_without_rain(toy, params):
    bd = ge.drain_breakdown(toy, ge.simulate(toy, params, {"rain_mm_h": 0, "duration_min": 30, "clog": {}}))
    assert bd["runoff_m3"] == 0 and all(v == 0 for v in bd["share"].values())


@pytest.mark.parametrize("rain", [10, 35, 60, 120])
def test_almaly_invariants(almaly, params, rain):
    res = ge.run(almaly, params, {"rain_mm_h": rain, "duration_min": 30, "clog": {}})
    check_invariants(almaly, res, params["runtime"]["inlet_fraction"])
    assert all(z["kind"] == "outlet" or not almaly.nodes[z["node_id"]].is_outlet for z in res["zones"])
    for z in res["zones"]:  # river and collector outlets never flood
        assert almaly.nodes[z["node_id"]].outlet_kind in (None, "boundary")


def test_almaly_golden_is_fresh():
    fresh = golden.render(golden.build_almaly_cases())
    assert GOLDEN_ALMALY_FILE.read_text(encoding="utf-8") == fresh, \
        "engine_golden_almaly.json is stale: run `cd backend && uv run python -m app.golden`"


def test_almaly_golden_covers_drains_and_scenarios():
    cases = json.loads(GOLDEN_ALMALY_FILE.read_text(encoding="utf-8"))
    assert {c["graph"] for c in cases} == {"toy_drains", "almaly"}
    assert [c["id"] for c in cases if c["graph"] == "almaly"] == ["clean_10", "clean_35", "clog_south_35", "clean_60"]
    for c in cases:
        assert set(c) == {"id", "graph", "input", "output", "breakdown"}
        assert set(c["breakdown"]["m3"]) == {"river", "collector", "boundary", "street", "street_sink",
                                             "street_boundary"}
