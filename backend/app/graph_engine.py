"""ArykNet graph hydrology engine (stage 1).

Pure functions, standard library only. The same algorithm is implemented in
TypeScript (frontend/src/engine/); both are pinned by data/fixtures/engine_golden.json.
Specification: docs/architecture.md, sections 6.1-6.3.

The engine knows nothing about geometry, elevations or Manning: all topology
(order, edge directions, capacities, surface receivers) is precomputed by
scripts/build_graph.py and read from aryk_graph.geojson.

Units: flows in l/s, volumes in m3, rain in mm/h, duration in minutes.
The engine never rounds; rounding is a UI concern.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping

MODEL_VERSION = "1"


class EngineInputError(ValueError):
    """Invalid simulation input (unknown edge id, out-of-range value)."""


@dataclass(frozen=True)
class Node:
    id: str
    order: int
    lon: float
    lat: float
    label: str
    catchment_m2: float
    is_outlet: bool
    outlet_capacity_lps: float
    is_sink: bool
    surface_to: str | None
    # Architecture §18.4: share of the street flow taken into the node's aryks/outlet; None -> runtime value.
    inlet_fraction: float | None = None
    # "boundary" | "river" | "collector" for outlets (absent in the pilot = "boundary"); None otherwise.
    outlet_kind: str | None = None
    # Part of a boundary outlet's capacity that is an assumed street drain (§18.4); 0 in the pilot.
    assumed_capacity_lps: float = 0.0


@dataclass(frozen=True)
class Aryk:
    id: str
    from_node: str
    to_node: str
    base_capacity_lps: float
    k_clog: float


@dataclass
class Graph:
    """Indexed view of aryk_graph.geojson used by the engine."""

    nodes: dict[str, Node]
    aryks: dict[str, Aryk]
    node_order: list[str]  # node ids by ascending `order`
    out_edges: dict[str, list[str]]  # node id -> outgoing aryk ids, ascending id
    street_by_pair: dict[frozenset[str], str]
    meta: dict[str, Any] = field(default_factory=dict)


def load_graph(geojson: Mapping[str, Any]) -> Graph:
    nodes: dict[str, Node] = {}
    aryks: dict[str, Aryk] = {}
    street_by_pair: dict[frozenset[str], str] = {}
    for feat in geojson["features"]:
        p = feat["properties"]
        kind = p["kind"]
        if kind == "node":
            lon, lat = feat["geometry"]["coordinates"][:2]
            inlet_fraction = p.get("inlet_fraction")
            if inlet_fraction is not None:
                inlet_fraction = float(inlet_fraction)
                if not 0.0 <= inlet_fraction <= 1.0:
                    raise ValueError(f"node {p['id']}: inlet_fraction must be within 0..1")
            is_outlet = bool(p["is_outlet"])
            outlet_kind = p.get("outlet_kind") or ("boundary" if is_outlet else None)
            if outlet_kind not in (None, "boundary", "river", "collector") or (outlet_kind is not None) != is_outlet:
                raise ValueError(f"node {p['id']}: bad outlet_kind {outlet_kind!r}")
            nodes[p["id"]] = Node(
                id=p["id"],
                order=int(p["order"]),
                lon=float(lon),
                lat=float(lat),
                label=p.get("label", p["id"]),
                catchment_m2=float(p["catchment_m2"]),
                is_outlet=is_outlet,
                outlet_capacity_lps=float(p.get("outlet_capacity_lps") or 0.0),
                is_sink=bool(p["is_sink"]),
                surface_to=p.get("surface_to"),
                inlet_fraction=inlet_fraction,
                outlet_kind=outlet_kind,
                assumed_capacity_lps=float(p.get("assumed_capacity_lps") or 0.0),
            )
        elif kind == "aryk":
            aryks[p["id"]] = Aryk(
                id=p["id"],
                from_node=p["from"],
                to_node=p["to"],
                base_capacity_lps=float(p["base_capacity_lps"]),
                k_clog=float(p.get("k_clog") or 0.0),
            )
        elif kind == "street":
            pair = frozenset((p["a"], p["b"]))
            # Several street features may join the same pair; keep the smallest id.
            if pair not in street_by_pair or p["id"] < street_by_pair[pair]:
                street_by_pair[pair] = p["id"]

    node_order = sorted(nodes, key=lambda nid: (nodes[nid].order, nid))
    out_edges: dict[str, list[str]] = {nid: [] for nid in nodes}
    for aid in sorted(aryks):
        a = aryks[aid]
        if a.from_node not in nodes or a.to_node not in nodes:
            raise ValueError(f"aryk {aid} references unknown node")
        if nodes[a.from_node].order >= nodes[a.to_node].order:
            raise ValueError(f"aryk {aid} does not follow ascending order")
        out_edges[a.from_node].append(aid)
    for n in nodes.values():
        if n.surface_to is not None:
            if n.surface_to not in nodes:
                raise ValueError(f"node {n.id}: unknown surface_to {n.surface_to}")
            if nodes[n.surface_to].order <= n.order:
                raise ValueError(f"node {n.id}: surface_to must follow ascending order")
    return Graph(
        nodes=nodes,
        aryks=aryks,
        node_order=node_order,
        out_edges=out_edges,
        street_by_pair=street_by_pair,
        meta=dict(geojson.get("meta") or {}),
    )


def load_graph_file(path: str | Path) -> Graph:
    with open(path, encoding="utf-8") as fh:
        return load_graph(json.load(fh))


def _runtime(params: Mapping[str, Any]) -> Mapping[str, Any]:
    return params["runtime"] if "runtime" in params else params


def normalize_input(graph: Graph, inp: Mapping[str, Any]) -> dict[str, Any]:
    """Validate and normalise an input dict: {rain_mm_h, duration_min, clog}."""
    try:
        rain = float(inp["rain_mm_h"])
        duration = float(inp["duration_min"])
    except (KeyError, TypeError, ValueError) as exc:
        raise EngineInputError("rain_mm_h and duration_min are required numbers") from exc
    if not (rain >= 0):
        raise EngineInputError("rain_mm_h must be >= 0")
    if not (duration > 0):
        raise EngineInputError("duration_min must be > 0")
    clog_in = inp.get("clog") or {}
    clog: dict[str, float] = {}
    for eid in sorted(clog_in):
        if eid not in graph.aryks:
            raise EngineInputError(f"unknown edge id: {eid}")
        k = float(clog_in[eid])
        if not (0.0 <= k <= 1.0):
            raise EngineInputError(f"k_clog for {eid} must be within 0..1")
        clog[eid] = k
    return {"rain_mm_h": inp["rain_mm_h"], "duration_min": inp["duration_min"], "clog": clog}


def _effective_k(graph: Graph, clog: Mapping[str, float]) -> dict[str, float]:
    return {aid: float(clog.get(aid, a.k_clog)) for aid, a in graph.aryks.items()}


def _lps_to_m3(lps: float, duration_min: float) -> float:
    return lps * duration_min * 60.0 / 1000.0


def simulate(graph: Graph, params: Mapping[str, Any], inp: Mapping[str, Any]) -> dict[str, Any]:
    """Steady-state routing (architecture §6.1). Returns the §6.3 result without recommendations."""
    rt = _runtime(params)
    norm = normalize_input(graph, inp)
    rain = float(norm["rain_mm_h"])
    duration = float(norm["duration_min"])
    runoff = float(rt["runoff_coeff"])
    inlet = float(rt["inlet_fraction"])
    k_eff = _effective_k(graph, norm["clog"])

    aryk_in = {nid: 0.0 for nid in graph.nodes}
    surf_in = {nid: 0.0 for nid in graph.nodes}
    nodes_out: dict[str, dict[str, float]] = {}
    edges_out: dict[str, dict[str, float]] = {}
    links: list[dict[str, Any]] = []

    for nid in graph.node_order:
        node = graph.nodes[nid]
        q_local = rain * node.catchment_m2 * runoff / 3600.0
        inlet_v = inlet if node.inlet_fraction is None else node.inlet_fraction
        aryk = q_local + aryk_in[nid] + inlet_v * surf_in[nid]
        caps = [(eid, graph.aryks[eid].base_capacity_lps * (1.0 - k_eff[eid])) for eid in graph.out_edges[nid]]
        outlet_cap = node.outlet_capacity_lps if node.is_outlet else 0.0
        cap = sum(c for _, c in caps) + outlet_cap
        carried = min(aryk, cap)
        for eid, c in caps:
            flow = carried * c / cap if cap > 0 else 0.0
            aryk_in[graph.aryks[eid].to_node] += flow
            edges_out[eid] = {"flow_lps": flow, "capacity_lps": c, "load": 0.0, "k_clog": k_eff[eid]}
        to_collector = carried * outlet_cap / cap if (node.is_outlet and cap > 0) else 0.0
        spill = aryk - carried
        surf_out = spill + (1.0 - inlet_v) * surf_in[nid]
        ponded = 0.0
        if node.surface_to is not None:
            surf_in[node.surface_to] += surf_out
            if surf_out > 0:
                pair = frozenset((nid, node.surface_to))
                links.append(
                    {
                        "from": nid,
                        "to": node.surface_to,
                        "street_id": graph.street_by_pair.get(pair),
                        "flow_lps": surf_out,
                    }
                )
        else:
            ponded = surf_out
        nodes_out[nid] = {
            "q_local_lps": q_local,
            "aryk_in_lps": aryk_in[nid],
            "surface_in_lps": surf_in[nid],
            "spill_lps": spill,
            "surface_out_lps": surf_out,
            "ponded_lps": ponded,
            "to_collector_lps": to_collector,
        }

    for eid, e in edges_out.items():
        if e["capacity_lps"] > 0:
            e["load"] = e["flow_lps"] / e["capacity_lps"]
        else:
            e["load"] = 1.0 if nodes_out[graph.aryks[eid].from_node]["spill_lps"] > 0 else 0.0

    zmin = float(rt["zone_min_volume_m3"])
    levels = [float(x) for x in rt["zone_levels_m3"]]
    zones: list[dict[str, Any]] = []
    for nid in graph.node_order:
        ponded = nodes_out[nid]["ponded_lps"]
        vol = _lps_to_m3(ponded, duration)
        if vol >= zmin:
            node = graph.nodes[nid]
            zones.append(
                {
                    "node_id": nid,
                    "lon": node.lon,
                    "lat": node.lat,
                    "label": node.label,
                    "kind": "outlet" if node.is_outlet else "sink",
                    "inflow_lps": ponded,
                    "volume_m3": vol,
                    "level": 1 + sum(1 for lv in levels if vol >= lv),
                }
            )
    zones.sort(key=lambda z: (-z["volume_m3"], z["node_id"]))

    sum_q = sum(n["q_local_lps"] for n in nodes_out.values())
    sum_col = sum(n["to_collector_lps"] for n in nodes_out.values())
    sum_pond = sum(n["ponded_lps"] for n in nodes_out.values())
    links.sort(key=lambda link: (link["from"], link["to"]))

    return {
        "model_version": MODEL_VERSION,
        "input": norm,
        "edges": {eid: edges_out[eid] for eid in sorted(edges_out)},
        "nodes": {nid: nodes_out[nid] for nid in sorted(nodes_out)},
        "surface_links": links,
        "zones": zones,
        "totals": {
            "runoff_m3": _lps_to_m3(sum_q, duration),
            "to_collector_m3": _lps_to_m3(sum_col, duration),
            "ponded_m3": _lps_to_m3(sum_pond, duration),
            "balance_error_lps": sum_q - sum_col - sum_pond,
        },
    }


def _ancestors(graph: Graph, result: Mapping[str, Any], target: str) -> list[str]:
    """Nodes that send water to `target` (aryks or surface links with non-zero flow), target included."""
    preds: dict[str, set[str]] = {nid: set() for nid in graph.nodes}
    for eid, e in result["edges"].items():
        if e["flow_lps"] > 0:
            a = graph.aryks[eid]
            preds[a.to_node].add(a.from_node)
    for link in result["surface_links"]:
        if link["flow_lps"] > 0:
            preds[link["to"]].add(link["from"])
    seen = {target}
    stack = [target]
    while stack:
        cur = stack.pop()
        for p in sorted(preds[cur]):
            if p not in seen:
                seen.add(p)
                stack.append(p)
    return sorted(seen, key=lambda nid: (graph.nodes[nid].order, nid))


def recommend(
    graph: Graph, params: Mapping[str, Any], inp: Mapping[str, Any], result: Mapping[str, Any]
) -> list[dict[str, Any]]:
    """Recommendations (architecture §6.2): compare model runs. Not AI."""
    rt = _runtime(params)
    rec = rt["recommend"]
    zmin = float(rt["zone_min_volume_m3"])
    min_m3 = float(rec["min_contribution_m3"])
    min_share = float(rec["min_contribution_share"])
    top_n = int(rec["top_overloaded"])
    norm = normalize_input(graph, inp)
    duration = float(norm["duration_min"])
    if not result["zones"]:
        return []

    clean_clog = {aid: 0.0 for aid in graph.aryks}
    clean = simulate(graph, params, {**norm, "clog": clean_clog})
    k_eff = _effective_k(graph, norm["clog"])
    clogged = sorted(aid for aid, k in k_eff.items() if k > 0)
    without: dict[str, dict[str, Any]] = {}  # edge id -> run with only that clog removed (lazy)

    def vol(res: Mapping[str, Any], nid: str) -> float:
        return _lps_to_m3(res["nodes"][nid]["ponded_lps"], duration)

    out: list[dict[str, Any]] = []
    for zone in result["zones"]:
        nid = zone["node_id"]
        v = zone["volume_m3"]
        v_clean = vol(clean, nid)
        item: dict[str, Any] = {
            "node_id": nid,
            "action": "clean" if v_clean < zmin else "rebuild",
            "volume_m3": v,
            "volume_clean_m3": v_clean,
            "clean_reduces_m3": v - v_clean,
            "clean_edges": [],
            "overloaded_edges": [],
            "gap_nodes": [],
        }
        if item["action"] == "clean":
            contrib = []
            for eid in clogged:
                if eid not in without:
                    clog = {**k_eff, eid: 0.0}
                    without[eid] = simulate(graph, params, {**norm, "clog": clog})
                reduces = v - vol(without[eid], nid)
                if reduces >= min_m3 and reduces >= min_share * v:
                    contrib.append({"edge_id": eid, "reduces_m3": reduces})
            contrib.sort(key=lambda c: (-c["reduces_m3"], c["edge_id"]))
            item["clean_edges"] = contrib
        else:
            overloaded = []
            gaps = []
            for anc in _ancestors(graph, clean, nid):
                spill = clean["nodes"][anc]["spill_lps"]
                if spill <= 0:
                    continue
                outs = graph.out_edges[anc]
                if outs:
                    for eid in outs:
                        overloaded.append({"edge_id": eid, "load": clean["edges"][eid]["load"], "spill_lps": spill})
                elif not graph.nodes[anc].is_outlet:
                    gaps.append((spill, anc))
            overloaded.sort(key=lambda o: (-o["spill_lps"], o["edge_id"]))
            item["overloaded_edges"] = overloaded[:top_n]
            gaps.sort(key=lambda g: (-g[0], g[1]))
            item["gap_nodes"] = [g[1] for g in gaps]
        out.append(item)
    return out


DRAIN_KINDS = ("river", "collector", "boundary")


def drain_breakdown(graph: Graph, result: Mapping[str, Any]) -> dict[str, Any]:
    """Where the runoff of a run went (architecture §18.4, §18.5). Pure; not part of the §6.3 result.

    m3 over the run duration:
      river      - to_collector of river outlets (bridges, river banks): data from OSM;
      collector  - what assumed street drains take: to_collector of collector outlets plus the assumed
                   share of boundary outlets (to_collector · assumed_capacity_lps / outlet_capacity_lps);
      boundary   - the rest of to_collector of boundary outlets: aryks continuing beyond the area;
      street     - ponded water (sinks and overloaded boundary outlets): left on the street;
        street_sink / street_boundary split it by where it stands.
    shares are of runoff_m3 (0 when there is no runoff). river + collector + boundary + street = runoff,
    up to the balance error of the run.
    """
    duration = float(result["input"]["duration_min"])
    sums = {k: 0.0 for k in DRAIN_KINDS}
    street_sink = street_boundary = 0.0
    for nid in graph.node_order:  # fixed summation order: both engines give the same floats
        node = graph.nodes[nid]
        res = result["nodes"][nid]
        to_col = res["to_collector_lps"]
        if node.outlet_kind == "boundary" and node.assumed_capacity_lps > 0:
            assumed = to_col * node.assumed_capacity_lps / node.outlet_capacity_lps
            sums["collector"] += assumed
            sums["boundary"] += to_col - assumed
        elif node.outlet_kind is not None:
            sums[node.outlet_kind] += to_col
        if node.is_outlet:
            street_boundary += res["ponded_lps"]
        else:
            street_sink += res["ponded_lps"]
    m3 = {k: _lps_to_m3(v, duration) for k, v in sums.items()}
    m3["street"] = _lps_to_m3(street_sink + street_boundary, duration)
    m3["street_sink"] = _lps_to_m3(street_sink, duration)
    m3["street_boundary"] = _lps_to_m3(street_boundary, duration)
    runoff = float(result["totals"]["runoff_m3"])
    share = {k: (v / runoff if runoff > 0 else 0.0) for k, v in m3.items()}
    return {"runoff_m3": runoff, "m3": m3, "share": share}


def run(graph: Graph, params: Mapping[str, Any], inp: Mapping[str, Any]) -> dict[str, Any]:
    """simulate + recommend: the full §6.3 result."""
    result = simulate(graph, params, inp)
    result["recommendations"] = recommend(graph, params, inp, result)
    return result
