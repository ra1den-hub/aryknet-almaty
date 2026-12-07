/**
 * ArykNet graph engine — TS mirror of backend/app/graph_engine.py.
 * Algorithm: docs/architecture.md §6.1 (simulate), §6.2 (recommend), §6.3 (result format).
 *
 * Rules that keep Python and TS bit-close:
 *  - nodes are visited by `order`, outgoing aryks by id (fixed summation order);
 *  - the engine never rounds; only the UI formats numbers;
 *  - string ordering is by code unit (`<`), same as Python's `sorted()` for ASCII ids.
 *
 * Pure functions, no dependencies, no React/DOM/MapLibre.
 */
import type {
  DrainBreakdown,
  DrainVolumes,
  EdgeResult,
  EngineGraph,
  NodeResult,
  Recommendation,
  RunResult,
  RuntimeParams,
  SimInput,
  SimResult,
  SurfaceLink,
  Zone,
} from './types';

export const MODEL_VERSION = '1';

const SECONDS_PER_MINUTE = 60;
const LITRES_PER_M3 = 1000;
const SECONDS_PER_HOUR = 3600;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** l/s sustained for `durationMin` minutes → m³. */
export function lpsToM3(lps: number, durationMin: number): number {
  return (lps * durationMin * SECONDS_PER_MINUTE) / LITRES_PER_M3;
}

/** Effective clog of an edge: input override, else the edge's own k_clog. */
function clogOf(graph: EngineGraph, input: SimInput, edgeId: string): number {
  const override = input.clog[edgeId];
  if (override !== undefined) return override;
  return graph.arykById.get(edgeId)?.k_clog ?? 0;
}

/** Street joining two nodes; several streets may join one pair — the smallest id wins (as in Python). */
function streetIdBetween(graph: EngineGraph, a: string, b: string): string | null {
  // graph.streets is sorted by id, so the first match is the smallest.
  const found = graph.streets.find((s) => (s.a === a && s.b === b) || (s.a === b && s.b === a));
  return found ? found.id : null;
}

function zoneLevel(volumeM3: number, levels: readonly number[]): number {
  let level = 1;
  for (const threshold of levels) if (volumeM3 >= threshold) level += 1;
  return level;
}

/** §6.1 — one forward pass over the DAG. */
export function simulate(graph: EngineGraph, params: RuntimeParams, input: SimInput): SimResult {
  const rain = input.rain_mm_h;

  const arykIn = new Map<string, number>();
  const surfIn = new Map<string, number>();
  const nodes: Record<string, NodeResult> = {};
  const edges: Record<string, EdgeResult> = {};
  const surfaceLinks: SurfaceLink[] = [];

  let sumLocal = 0;
  let sumCollector = 0;
  let sumPonded = 0;

  for (const v of graph.nodes) {
    const qLocal = (rain * v.catchment_m2 * params.runoff_coeff) / SECONDS_PER_HOUR;
    const inAryk = arykIn.get(v.id) ?? 0;
    const inSurf = surfIn.get(v.id) ?? 0;
    // §18.4: a node may take its own share of the street flow (bridges, assumed street drains)
    const inlet = v.inlet_fraction ?? params.inlet_fraction;
    const aryk = qLocal + inAryk + inlet * inSurf;

    const outs = graph.outgoing.get(v.id) ?? [];
    const caps = outs.map((e) => e.base_capacity_lps * (1 - clogOf(graph, input, e.id)));
    let cap = 0;
    for (const c of caps) cap += c;
    if (v.is_outlet) cap += v.outlet_capacity_lps;

    const carried = Math.min(aryk, cap);
    outs.forEach((e, i) => {
      const c = caps[i] ?? 0;
      const flow = cap > 0 ? (carried * c) / cap : 0;
      arykIn.set(e.to, (arykIn.get(e.to) ?? 0) + flow);
      edges[e.id] = { flow_lps: flow, capacity_lps: c, load: 0, k_clog: clogOf(graph, input, e.id) };
    });
    const toCollector = v.is_outlet && cap > 0 ? (carried * v.outlet_capacity_lps) / cap : 0;
    const spill = aryk - carried;
    const surfOut = spill + (1 - inlet) * inSurf;

    let ponded = 0;
    if (v.surface_to !== null) {
      surfIn.set(v.surface_to, (surfIn.get(v.surface_to) ?? 0) + surfOut);
      if (surfOut > 0) {
        surfaceLinks.push({
          from: v.id,
          to: v.surface_to,
          street_id: streetIdBetween(graph, v.id, v.surface_to),
          flow_lps: surfOut,
        });
      }
    } else {
      ponded = surfOut;
    }

    nodes[v.id] = {
      q_local_lps: qLocal,
      aryk_in_lps: inAryk,
      surface_in_lps: inSurf,
      spill_lps: spill,
      surface_out_lps: surfOut,
      ponded_lps: ponded,
      to_collector_lps: toCollector,
    };
    sumLocal += qLocal;
    sumCollector += toCollector;
    sumPonded += ponded;
  }

  // load needs the spill of the edge's source node, so it is filled after the pass.
  for (const e of graph.aryks) {
    const r = edges[e.id];
    if (!r) continue;
    r.load = r.capacity_lps > 0 ? r.flow_lps / r.capacity_lps : (nodes[e.from]?.spill_lps ?? 0) > 0 ? 1 : 0;
  }

  surfaceLinks.sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to));

  const zones: Zone[] = [];
  for (const v of graph.nodes) {
    const ponded = nodes[v.id]?.ponded_lps ?? 0;
    const volume = lpsToM3(ponded, input.duration_min);
    if (volume < params.zone_min_volume_m3) continue;
    zones.push({
      node_id: v.id,
      lon: v.lon,
      lat: v.lat,
      label: v.label,
      kind: v.is_outlet ? 'outlet' : 'sink',
      inflow_lps: ponded,
      volume_m3: volume,
      level: zoneLevel(volume, params.zone_levels_m3),
    });
  }
  zones.sort((a, b) => b.volume_m3 - a.volume_m3 || cmp(a.node_id, b.node_id));

  return {
    model_version: MODEL_VERSION,
    input: { rain_mm_h: input.rain_mm_h, duration_min: input.duration_min, clog: { ...input.clog } },
    edges,
    nodes,
    surface_links: surfaceLinks,
    zones,
    totals: {
      runoff_m3: lpsToM3(sumLocal, input.duration_min),
      to_collector_m3: lpsToM3(sumCollector, input.duration_min),
      ponded_m3: lpsToM3(sumPonded, input.duration_min),
      balance_error_lps: sumLocal - (sumCollector + sumPonded),
    },
  };
}

function pondedM3(result: SimResult, nodeId: string): number {
  return lpsToM3(result.nodes[nodeId]?.ponded_lps ?? 0, result.input.duration_min);
}

/** Nodes upstream of `target` (target included) along links that carry water. */
function ancestors(graph: EngineGraph, result: SimResult, target: string): Set<string> {
  const parents = new Map<string, string[]>();
  const link = (from: string, to: string): void => {
    const list = parents.get(to);
    if (list) list.push(from);
    else parents.set(to, [from]);
  };
  for (const e of graph.aryks) if ((result.edges[e.id]?.flow_lps ?? 0) > 0) link(e.from, e.to);
  for (const s of result.surface_links) if (s.flow_lps > 0) link(s.from, s.to);

  const seen = new Set<string>([target]);
  const stack = [target];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    for (const p of parents.get(id) ?? []) {
      if (!seen.has(p)) {
        seen.add(p);
        stack.push(p);
      }
    }
  }
  return seen;
}

/** §6.2 — recommendations from comparing model runs (not AI). */
export function recommend(
  graph: EngineGraph,
  params: RuntimeParams,
  input: SimInput,
  result: SimResult,
): Recommendation[] {
  const rp = params.recommend;
  const allClean: Record<string, number> = {};
  for (const e of graph.aryks) allClean[e.id] = 0;
  const clean = simulate(graph, params, { ...input, clog: allClean });

  const clogged = graph.aryks.map((e) => e.id).filter((id) => clogOf(graph, input, id) > 0);
  // One extra run per clogged edge, shared by all zones.
  const withoutClog = new Map<string, SimResult>();
  const runWithout = (edgeId: string): SimResult => {
    let r = withoutClog.get(edgeId);
    if (!r) {
      r = simulate(graph, params, { ...input, clog: { ...input.clog, [edgeId]: 0 } });
      withoutClog.set(edgeId, r);
    }
    return r;
  };

  return result.zones.map((zone): Recommendation => {
    const volume = zone.volume_m3;
    const volumeClean = pondedM3(clean, zone.node_id);
    const base: Recommendation = {
      node_id: zone.node_id,
      action: 'clean',
      volume_m3: volume,
      volume_clean_m3: volumeClean,
      clean_reduces_m3: volume - volumeClean,
      clean_edges: [],
      overloaded_edges: [],
      gap_nodes: [],
    };

    if (volumeClean < params.zone_min_volume_m3) {
      const contributors = clogged
        .map((edgeId) => ({ edge_id: edgeId, reduces_m3: volume - pondedM3(runWithout(edgeId), zone.node_id) }))
        .filter((c) => c.reduces_m3 >= rp.min_contribution_m3 && c.reduces_m3 >= rp.min_contribution_share * volume)
        .sort((a, b) => b.reduces_m3 - a.reduces_m3 || cmp(a.edge_id, b.edge_id));
      return { ...base, clean_edges: contributors };
    }

    const upstream = ancestors(graph, clean, zone.node_id);
    const spilling = graph.nodes.filter((n) => upstream.has(n.id) && (clean.nodes[n.id]?.spill_lps ?? 0) > 0);
    const overloaded = spilling
      .flatMap((n) => {
        const spill = clean.nodes[n.id]?.spill_lps ?? 0;
        return (graph.outgoing.get(n.id) ?? []).map((e) => ({
          edge_id: e.id,
          load: clean.edges[e.id]?.load ?? 0,
          spill_lps: spill,
        }));
      })
      .sort((a, b) => b.spill_lps - a.spill_lps || cmp(a.edge_id, b.edge_id))
      .slice(0, rp.top_overloaded);
    // An outlet without aryks still drains to the collector: it is not a "gap".
    const gaps = spilling
      .filter((n) => !n.is_outlet && (graph.outgoing.get(n.id) ?? []).length === 0)
      .map((n) => ({ id: n.id, spill: clean.nodes[n.id]?.spill_lps ?? 0 }))
      .sort((a, b) => b.spill - a.spill || cmp(a.id, b.id))
      .map((g) => g.id);
    return { ...base, action: 'rebuild', overloaded_edges: overloaded, gap_nodes: gaps };
  });
}

/**
 * Where the runoff of a run went (architecture §18.4/§18.5) — mirror of Python `drain_breakdown`.
 * Not part of the §6.3 result. Summed in node order, so both engines give the same floats:
 *  - river: to_collector of river outlets (OSM data);
 *  - collector: assumed street drains, plus the assumed share of boundary outlets
 *    (to_collector · assumed_capacity_lps / outlet_capacity_lps);
 *  - boundary: the rest of boundary outlets — aryks continuing beyond the area;
 *  - street: ponded water, split into street_sink / street_boundary by where it stands.
 */
export function drainBreakdown(graph: EngineGraph, result: SimResult): DrainBreakdown {
  const duration = result.input.duration_min;
  const sums = { river: 0, collector: 0, boundary: 0 };
  let streetSink = 0;
  let streetBoundary = 0;
  for (const node of graph.nodes) {
    const r = result.nodes[node.id];
    if (!r) continue;
    const toCol = r.to_collector_lps;
    if (node.outlet_kind === 'boundary' && node.assumed_capacity_lps > 0) {
      const assumed = node.outlet_capacity_lps > 0 ? (toCol * node.assumed_capacity_lps) / node.outlet_capacity_lps : 0;
      sums.collector += assumed;
      sums.boundary += toCol - assumed;
    } else if (node.outlet_kind !== null) {
      sums[node.outlet_kind] += toCol;
    }
    if (node.is_outlet) streetBoundary += r.ponded_lps;
    else streetSink += r.ponded_lps;
  }
  const m3: DrainVolumes = {
    river: lpsToM3(sums.river, duration),
    collector: lpsToM3(sums.collector, duration),
    boundary: lpsToM3(sums.boundary, duration),
    street: lpsToM3(streetSink + streetBoundary, duration),
    street_sink: lpsToM3(streetSink, duration),
    street_boundary: lpsToM3(streetBoundary, duration),
  };
  const runoff = result.totals.runoff_m3;
  const shareOf = (v: number) => (runoff > 0 ? v / runoff : 0);
  const share: DrainVolumes = {
    river: shareOf(m3.river),
    collector: shareOf(m3.collector),
    boundary: shareOf(m3.boundary),
    street: shareOf(m3.street),
    street_sink: shareOf(m3.street_sink),
    street_boundary: shareOf(m3.street_boundary),
  };
  return { runoff_m3: runoff, m3, share };
}

/** simulate + recommend: the full §6.3 result. */
export function run(graph: EngineGraph, params: RuntimeParams, input: SimInput): RunResult {
  const result = simulate(graph, params, input);
  return { ...result, recommendations: recommend(graph, params, input, result) };
}
