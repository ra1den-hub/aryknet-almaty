/**
 * Loads everything the map page needs from `data/` (Vite alias `@data`, architecture §4/§8).
 * Files produced later by Miku's pipeline are discovered with `import.meta.glob`, so the build
 * keeps working before they exist; until then a temporary dev grid from `src/dev/` is used.
 */
import paramsJson from '@data/model_params.json';
import areasJson from '@data/areas.json';
import { indexGraph } from '../engine/graph';
import { simulate } from '../engine/graphEngine';
import type { EngineGraph, ModelParams, RuntimeParams } from '../engine/types';
import type { BackgroundCollection, BBox, BuildingCollection, Dataset, Scenario } from './types';

const graphFiles = import.meta.glob<unknown>('@data/aryk_graph.geojson', { import: 'default' });
const streetsFiles = import.meta.glob<unknown>('@data/streets.geojson', { import: 'default' });
const scenarioFiles = import.meta.glob<unknown>('@data/scenarios.json', { import: 'default' });
const buildingFiles = import.meta.glob<unknown>('@data/buildings.geojson', { import: 'default' });

const firstLoader = (files: Record<string, () => Promise<unknown>>) => Object.values(files)[0];

function isScenarioList(v: unknown): v is Scenario[] {
  return (
    Array.isArray(v) &&
    v.every(
      (s) =>
        typeof s === 'object' &&
        s !== null &&
        typeof (s as Scenario).id === 'string' &&
        typeof (s as Scenario).rain_mm_h === 'number' &&
        typeof (s as Scenario).duration_min === 'number' &&
        typeof (s as Scenario).clog === 'object',
    )
  );
}

const isFeatureCollection = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && (v as { type?: unknown }).type === 'FeatureCollection' && Array.isArray((v as { features?: unknown }).features);

function isBackground(v: unknown): v is BackgroundCollection {
  return isFeatureCollection(v);
}

function isBuildings(v: unknown): v is BuildingCollection {
  return isFeatureCollection(v);
}

function defaultBbox(): BBox {
  const areas = areasJson as { default?: string; areas?: Record<string, { bbox?: number[] }> };
  const bbox = areas.areas?.[areas.default ?? 'pilot']?.bbox;
  return bbox && bbox.length === 4 ? (bbox as BBox) : [76.9455, 43.2383, 76.9585, 43.2518];
}

/** Background from the graph's own streets — used if streets.geojson is missing. */
function backgroundFromGraph(dataset: Pick<Dataset, 'graph'>): BackgroundCollection {
  return {
    type: 'FeatureCollection',
    features: dataset.graph.streets.map((s) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: s.coords },
      properties: { kind: 'street', highway: s.highway, name: s.name },
    })),
  };
}

const FALLBACK_CLOG = 0.9;
const FALLBACK_RAIN = 35;
const FALLBACK_DURATION = 30;

/**
 * Used only while `data/scenarios.json` is missing: the §5.5 set, with the clogged edge picked
 * the way the spec describes it — the southernmost single aryk whose 90 % clog creates a zone
 * that the clean network does not have at 35 mm/h. Miku's file replaces this as soon as it lands.
 */
export function fallbackScenarios(graph: EngineGraph, params: RuntimeParams): Scenario[] {
  const base = { rain_mm_h: FALLBACK_RAIN, duration_min: FALLBACK_DURATION };
  const clean = new Set(simulate(graph, params, { ...base, clog: {} }).zones.map((z) => z.node_id));
  const order = new Map(graph.nodes.map((n) => [n.id, n.order]));
  const candidates = [...graph.aryks].sort((a, b) => (order.get(a.from) ?? 0) - (order.get(b.from) ?? 0) || (a.id < b.id ? -1 : 1));
  const pick = candidates.find((e) =>
    simulate(graph, params, { ...base, clog: { [e.id]: FALLBACK_CLOG } }).zones.some((z) => !clean.has(z.node_id)),
  );
  return [
    { id: 'clean_10', title_key: 'scenario.clean_10', rain_mm_h: 10, duration_min: FALLBACK_DURATION, clog: {} },
    { id: 'clean_35', title_key: 'scenario.clean_35', ...base, clog: {} },
    { id: 'clog_south_35', title_key: 'scenario.clog_south_35', ...base, clog: pick ? { [pick.id]: FALLBACK_CLOG } : {} },
    { id: 'clean_60', title_key: 'scenario.clean_60', rain_mm_h: 60, duration_min: FALLBACK_DURATION, clog: {} },
  ];
}

export async function loadDataset(): Promise<Dataset> {
  const params = (paramsJson as ModelParams).runtime;
  const loadGraph = firstLoader(graphFiles);

  if (!loadGraph) {
    const mock = await import('../dev/mockPilot');
    const graph = indexGraph(mock.buildMockGraph());
    const clogNode = graph.nodes.find((n) => n.label === mock.MOCK_CLOG_NODE_LABEL);
    const clogEdges = clogNode ? (graph.outgoing.get(clogNode.id) ?? []).map((e) => e.id) : [];
    return {
      graph,
      params,
      background: mock.buildMockBackground(),
      buildings: null,
      scenarios: mock.mockScenarios(clogEdges),
      bbox: (graph.meta.bbox as BBox | undefined) ?? defaultBbox(),
      isMock: true,
    };
  }

  const loadStreets = firstLoader(streetsFiles);
  const loadScenarios = firstLoader(scenarioFiles);
  const loadBuildings = firstLoader(buildingFiles);
  const [graphRaw, streetsRaw, scenariosRaw, buildingsRaw] = await Promise.all([
    loadGraph(),
    loadStreets ? loadStreets() : Promise.resolve(undefined),
    loadScenarios ? loadScenarios() : Promise.resolve(undefined),
    loadBuildings ? loadBuildings() : Promise.resolve(undefined),
  ]);
  const graph = indexGraph(graphRaw);
  const scenarios = isScenarioList(scenariosRaw) ? scenariosRaw : fallbackScenarios(graph, params);
  return {
    graph,
    params,
    background: isBackground(streetsRaw) ? streetsRaw : backgroundFromGraph({ graph }),
    buildings: isBuildings(buildingsRaw) ? buildingsRaw : null,
    scenarios,
    bbox: Array.isArray(graph.meta.bbox) && graph.meta.bbox.length === 4 ? graph.meta.bbox : defaultBbox(),
    isMock: false,
  };
}
