import { describe, expect, it } from 'vitest';
import toyRaw from '@data/fixtures/toy_aryk_graph.geojson';
import paramsRaw from '@data/model_params.json';
import { indexGraph } from './graph';
import { lpsToM3, recommend, run, simulate } from './graphEngine';
import type { EngineGraph, ModelParams, RunResult, SimInput } from './types';

const params = (paramsRaw as ModelParams).runtime;
const toy = indexGraph(toyRaw);

/** Files that appear later (Miku's pipeline) are picked up automatically when present. */
const goldenFiles = import.meta.glob<unknown>('@data/fixtures/engine_golden.json', { eager: true, import: 'default' });
const pilotFiles = import.meta.glob<unknown>('@data/aryk_graph.geojson', { eager: true, import: 'default' });
const golden = Object.values(goldenFiles)[0] as GoldenCase[] | undefined;
const pilotRaw = Object.values(pilotFiles)[0];
const graphs: Record<string, EngineGraph | undefined> = {
  toy,
  pilot: pilotRaw === undefined ? undefined : indexGraph(pilotRaw),
};

interface GoldenCase {
  graph: string;
  input: SimInput;
  output: RunResult;
}

const BALANCE_TOL = 1e-6;
const ABS_TOL = 1e-6;
const REL_TOL = 1e-9;

const input = (rain: number, clog: Record<string, number> = {}, duration = 30): SimInput => ({
  rain_mm_h: rain,
  duration_min: duration,
  clog,
});

/** Numbers within 1e-6 abs + 1e-9 rel, everything else exactly (§6.5). Returns the first mismatch path. */
function diff(expected: unknown, actual: unknown, path = '$'): string | null {
  if (typeof expected === 'number' && typeof actual === 'number') {
    const tol = ABS_TOL + REL_TOL * Math.abs(expected);
    return Math.abs(expected - actual) <= tol ? null : `${path}: expected ${expected}, got ${actual}`;
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) return `${path}: array vs non-array`;
    if (expected.length !== actual.length) return `${path}: length ${expected.length} vs ${actual.length}`;
    for (let i = 0; i < expected.length; i++) {
      const d = diff(expected[i], actual[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (typeof expected === 'object' && expected !== null && typeof actual === 'object' && actual !== null) {
    const ek = Object.keys(expected).sort();
    const ak = Object.keys(actual).sort();
    if (ek.join('|') !== ak.join('|')) return `${path}: keys [${ek.join(', ')}] vs [${ak.join(', ')}]`;
    for (const k of ek) {
      const d = diff((expected as Record<string, unknown>)[k], (actual as Record<string, unknown>)[k], `${path}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return Object.is(expected, actual) ? null : `${path}: expected ${String(expected)}, got ${String(actual)}`;
}

function checkInvariants(graph: EngineGraph, inp: SimInput): RunResult {
  const r = run(graph, params, inp);
  let local = 0;
  let collector = 0;
  let ponded = 0;
  for (const n of Object.values(r.nodes)) {
    local += n.q_local_lps;
    collector += n.to_collector_lps;
    ponded += n.ponded_lps;
    for (const v of Object.values(n)) expect(v).toBeGreaterThanOrEqual(0);
  }
  expect(Math.abs(local - collector - ponded)).toBeLessThanOrEqual(BALANCE_TOL);
  expect(Math.abs(r.totals.balance_error_lps)).toBeLessThanOrEqual(BALANCE_TOL);
  for (const e of Object.values(r.edges)) {
    expect(e.flow_lps).toBeGreaterThanOrEqual(0);
    expect(e.flow_lps).toBeLessThanOrEqual(e.capacity_lps + 1e-9);
    expect(e.load).toBeGreaterThanOrEqual(0);
  }
  return r;
}

describe('graph indexing', () => {
  it('sorts nodes by order and outgoing aryks by id', () => {
    expect(toy.nodes.map((n) => n.id)).toEqual(['n001', 'n002', 'n003', 'n004', 'n006', 'n005']);
    expect(toy.outgoing.get('n004')?.map((e) => e.id)).toEqual(['a_n004_n005_R', 'a_n004_n006_L', 'a_n004_n006_R']);
    expect(toy.outgoing.get('n003')).toEqual([]);
  });

  it('rejects an edge that goes against the order', () => {
    const bad = structuredClone(toyRaw) as { features: { properties: Record<string, unknown> }[] };
    const edge = bad.features.find((f) => f.properties.id === 'a_n001_n002_L');
    if (!edge) throw new Error('fixture changed');
    edge.properties.from = 'n002';
    edge.properties.to = 'n001';
    expect(() => indexGraph(bad)).toThrow(/order/);
  });
});

describe('simulate — invariants on toy graph', () => {
  const cases: [string, SimInput][] = [
    ['no rain', input(0)],
    ['10 mm/h', input(10)],
    ['35 mm/h', input(35)],
    ['60 mm/h', input(60)],
    ['200 mm/h, 12 h', input(200, {}, 720)],
    ['k = 1 on the only edge to n003 path', input(35, { a_n001_n003_R: 1 })],
    ['all edges fully clogged', input(60, Object.fromEntries(toy.aryks.map((e) => [e.id, 1])))],
    ['partial clogs', input(35, { a_n004_n006_L: 0.9, a_n001_n002_R: 0.5 })],
  ];
  it.each(cases)('%s: mass balance, bounds, non-negative', (_name, inp) => {
    checkInvariants(toy, inp);
  });

  it('is deterministic', () => {
    const inp = input(47, { a_n004_n006_L: 0.6 });
    expect(run(toy, params, inp)).toEqual(run(toy, params, inp));
  });

  it('computes q_local from rain and catchment', () => {
    const r = simulate(toy, params, input(36));
    for (const n of toy.nodes) {
      // mm/h · m² / 3600 = l/s
      expect(r.nodes[n.id]?.q_local_lps).toBeCloseTo((36 * n.catchment_m2 * params.runoff_coeff) / 3600, 9);
    }
  });

  it('a node without outgoing aryks spills everything to the street', () => {
    const r = simulate(toy, params, input(35));
    const n003 = r.nodes.n003;
    expect(n003?.spill_lps).toBeCloseTo((n003?.q_local_lps ?? 0) + (n003?.aryk_in_lps ?? 0), 9);
    expect(r.surface_links.some((s) => s.from === 'n003' && s.to === 'n004' && s.street_id === 's_n003_n004')).toBe(true);
  });

  it('k = 1 gives zero capacity, zero flow and load 1 when the node spills', () => {
    // n002 has a single outgoing aryk: with it blocked, all local water spills.
    expect(toy.outgoing.get('n002')?.map((e) => e.id)).toEqual(['a_n002_n004_R']);
    const r = simulate(toy, params, input(35, { a_n002_n004_R: 1 }));
    expect(r.edges.a_n002_n004_R).toMatchObject({ flow_lps: 0, capacity_lps: 0, k_clog: 1, load: 1 });
  });

  it('volumes follow lps · T · 60 / 1000 and zones are sorted by volume', () => {
    const r = simulate(toy, params, input(60, {}, 45));
    for (const z of r.zones) {
      expect(z.volume_m3).toBeCloseTo(lpsToM3(r.nodes[z.node_id]?.ponded_lps ?? 0, 45), 12);
      expect(z.volume_m3).toBeGreaterThanOrEqual(params.zone_min_volume_m3);
    }
    const volumes = r.zones.map((z) => z.volume_m3);
    expect(volumes).toEqual([...volumes].sort((a, b) => b - a));
    expect(r.surface_links.map((s) => s.from)).toEqual([...r.surface_links.map((s) => s.from)].sort());
  });

  it('outlet overload is a zone of kind "outlet", the sink a zone of kind "sink"', () => {
    const r = simulate(toy, params, input(60));
    const kinds = Object.fromEntries(r.zones.map((z) => [z.node_id, z.kind]));
    expect(kinds.n006).toBe('outlet');
    expect(kinds.n005).toBe('sink');
  });
});

describe('recommend', () => {
  it('without clogs there are no "clean" recommendations with contributors', () => {
    const inp = input(60);
    const r = simulate(toy, params, inp);
    for (const rec of recommend(toy, params, inp, r)) expect(rec.clean_edges).toEqual([]);
  });

  it('a clog that creates a zone is named as the edge to clean', () => {
    // Find a single clog that creates a zone the clean network does not have.
    let checked = 0;
    for (const rain of [10, 20, 35]) {
      const cleanZones = new Set(simulate(toy, params, input(rain)).zones.map((z) => z.node_id));
      for (const e of toy.aryks) {
        const r = run(toy, params, input(rain, { [e.id]: 0.9 }));
        for (const fresh of r.recommendations.filter((rec) => !cleanZones.has(rec.node_id))) {
          expect(fresh.action).toBe('clean');
          expect(fresh.clean_edges[0]?.edge_id).toBe(e.id);
          checked += 1;
        }
      }
    }
    // If the toy fixture changes so that no single clog creates a zone, this test must be revisited.
    expect(checked).toBeGreaterThan(0);
  });

  it('heavy rain gives "rebuild" with overloaded edges or gap nodes', () => {
    const r = run(toy, params, input(80));
    const rebuild = r.recommendations.filter((rec) => rec.action === 'rebuild');
    expect(rebuild.length).toBeGreaterThan(0);
    for (const rec of rebuild) expect(rec.overloaded_edges.length + rec.gap_nodes.length).toBeGreaterThan(0);
  });
});

describe.skipIf(golden === undefined)('golden: TS engine matches Python (§6.5)', () => {
  const cases = golden ?? [];
  it.each(cases.map((c, i) => [`${i}: ${c.graph} ${JSON.stringify(c.input)}`, c] as const))('%s', (_name, c) => {
    const graph = graphs[c.graph];
    if (!graph) throw new Error(`golden references graph "${c.graph}" that is not available`);
    const actual = run(graph, params, c.input);
    expect(diff(c.output, actual)).toBeNull();
  });
});

describe.skipIf(graphs.pilot === undefined)('pilot graph invariants', () => {
  it.each([10, 35, 60])('%d mm/h keeps the balance', (rain) => {
    if (graphs.pilot) checkInvariants(graphs.pilot, input(rain));
  });
});
