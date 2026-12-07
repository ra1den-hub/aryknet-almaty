/**
 * Loads everything the map page needs for one area (architecture §8, §18.3): the raw files come
 * from `sources.ts` (shared with the preloader), are validated and indexed here, inside the map
 * page chunk. The dev grid from `src/dev/` is used only when no area is built at all.
 */
import paramsJson from '@data/model_params.json';
import { indexGraph } from '../engine/graph';
import type { EngineGraph, LonLat, ModelParams, RuntimeParams } from '../engine/types';
import { NO_AREAS_BUILT } from './areas';
import { AreaDataError, loadAreaOutlineSource, loadAreaSources } from './sources';
import type { AreaOutline, AreaTraits, BackgroundCollection, BBox, BuildingCollection, Dataset, Scenario } from './types';

/** Model parameters are shared by all areas (architecture §18.4). */
export const RUNTIME_PARAMS: RuntimeParams = (paramsJson as ModelParams).runtime;

/** DESIGN.md §10: "dense area" — more aryks than this. */
const DENSE_ARYKS = 600;
/** A street is "with assumed drains" when it holds at least this share of the collector nodes. */
const ASSUMED_STREET_SHARE = 0.1;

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

const isFeatureCollection = (v: unknown): v is { type: 'FeatureCollection'; features: unknown[] } =>
  typeof v === 'object' && v !== null && (v as { type?: unknown }).type === 'FeatureCollection' && Array.isArray((v as { features?: unknown }).features);

const isLonLat = (p: unknown): p is LonLat => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number';
const isRing = (v: unknown): v is LonLat[] => Array.isArray(v) && v.length >= 3 && v.every(isLonLat);

function closed(ring: readonly LonLat[]): LonLat[] {
  const out = ring.map((p) => [p[0], p[1]] as LonLat);
  const first = out[0] as LonLat;
  const last = out[out.length - 1] as LonLat;
  if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0], first[1]]);
  return out;
}

/** Outer ring of the first Polygon / MultiPolygon in `boundary.geojson`. */
function boundaryRing(raw: unknown): LonLat[] | null {
  if (!isFeatureCollection(raw)) return null;
  for (const f of raw.features) {
    const geometry = (f as { geometry?: { type?: string; coordinates?: unknown } }).geometry;
    if (geometry?.type === 'Polygon' && Array.isArray(geometry.coordinates) && isRing(geometry.coordinates[0])) {
      return closed(geometry.coordinates[0]);
    }
    if (geometry?.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
      const polygon = geometry.coordinates[0];
      if (Array.isArray(polygon) && isRing(polygon[0])) return closed(polygon[0]);
    }
  }
  return null;
}

/** `meta.frame` may come as an array or as a JSON string of one (almaly). */
function metaFrame(graph: EngineGraph): LonLat[] | null {
  let frame: unknown = graph.meta.frame;
  if (typeof frame === 'string') {
    try {
      frame = JSON.parse(frame);
    } catch {
      return null;
    }
  }
  return isRing(frame) ? closed(frame) : null;
}

function bboxRing([w, s, e, n]: BBox): LonLat[] {
  return [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];
}

/** The area polygon (boundary file) or the pilot's rotated frame, else the bbox. */
export function areaOutline(graph: EngineGraph, bbox: BBox, boundary: unknown): AreaOutline {
  const polygon = boundaryRing(boundary);
  if (polygon) return { kind: 'polygon', ring: polygon };
  return { kind: 'frame', ring: metaFrame(graph) ?? bboxRing(bbox) };
}

function graphBBox(graph: EngineGraph): BBox {
  const bbox = graph.meta.bbox;
  if (Array.isArray(bbox) && bbox.length === 4 && bbox.every((x) => typeof x === 'number')) return bbox;
  throw new AreaDataError(`graph of ${String(graph.meta.area)}: meta.bbox is missing`);
}

/** Street lines of the graph — the offline background of areas whose streets file has none. */
function backgroundFromGraph(graph: EngineGraph): BackgroundCollection['features'] {
  return graph.streets.map((s) => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: s.coords },
    properties: { kind: 'street', highway: s.highway, name: s.name },
  }));
}

/** §18.3: if the file has no `kind: street` objects, the background is the graph's streets plus the file. */
export function buildBackground(graph: EngineGraph, streets: unknown): BackgroundCollection {
  const file = isFeatureCollection(streets) ? (streets as BackgroundCollection).features : [];
  const hasStreets = file.some((f) => f.properties?.kind === 'street');
  return { type: 'FeatureCollection', features: hasStreets ? file : [...backgroundFromGraph(graph), ...file] };
}

/** Names of the streets where the build assumed street drains (DESIGN.md §10.2 disclaimer). */
function assumedStreets(graph: EngineGraph): { ru: string; kk: string }[] {
  const collectors = graph.nodes.filter((n) => n.outlet_kind === 'collector');
  const counts = new Map<string, number>();
  for (const n of collectors) for (const s of n.streets) counts.set(s, (counts.get(s) ?? 0) + 1);
  const min = Math.max(2, ASSUMED_STREET_SHARE * collectors.length);
  const kk = new Map(graph.streets.filter((s) => s.name_kk).map((s) => [s.name, s.name_kk as string]));
  return [...counts.entries()]
    .filter(([, c]) => c >= min)
    .sort(([a, ca], [b, cb]) => cb - ca || (a < b ? -1 : 1))
    .map(([ru]) => ({ ru, kk: kk.get(ru) ?? ru }));
}

export function areaTraits(graph: EngineGraph): AreaTraits {
  return {
    drains: graph.nodes.some((n) => n.outlet_kind === 'river' || n.outlet_kind === 'collector'),
    dense: graph.aryks.length > DENSE_ARYKS,
    assumedStreets: assumedStreets(graph),
  };
}

export async function loadDataset(area: string): Promise<Dataset> {
  const params = RUNTIME_PARAMS;

  if (NO_AREAS_BUILT) {
    const mock = await import('../dev/mockPilot');
    const graph = indexGraph(mock.buildMockGraph());
    const clogNode = graph.nodes.find((n) => n.label === mock.MOCK_CLOG_NODE_LABEL);
    const clogEdges = clogNode ? (graph.outgoing.get(clogNode.id) ?? []).map((e) => e.id) : [];
    const bbox = graph.meta.bbox as BBox;
    return {
      area,
      graph,
      params,
      background: mock.buildMockBackground(),
      buildings: null,
      scenarios: mock.mockScenarios(clogEdges),
      bbox,
      outline: areaOutline(graph, bbox, null),
      traits: areaTraits(graph),
      isMock: true,
    };
  }

  const raw = await loadAreaSources(area);
  const graph = indexGraph(raw.graph);
  if (!isScenarioList(raw.scenarios)) throw new AreaDataError(`data/areas/${area}/scenarios.json: expected a list of scenarios`);
  const bbox = graphBBox(graph);
  return {
    area,
    graph,
    params,
    background: buildBackground(graph, raw.streets),
    buildings: isFeatureCollection(raw.buildings) ? (raw.buildings as BuildingCollection) : null,
    scenarios: raw.scenarios,
    bbox,
    outline: areaOutline(graph, bbox, raw.boundary),
    traits: areaTraits(graph),
    isMock: false,
  };
}

async function readOutline(area: string): Promise<AreaOutline> {
  const raw = await loadAreaOutlineSource(area);
  const polygon = boundaryRing(raw.boundary);
  if (polygon) return { kind: 'polygon', ring: polygon };
  const graph = indexGraph(raw.graph);
  return areaOutline(graph, graphBBox(graph), null);
}

const outlines = new Map<string, Promise<AreaOutline>>();

/** Outline of another area (the neighbour's "shadow" on the map, the photo's area check); cached, a failure is retried. */
export function loadOutline(area: string): Promise<AreaOutline> {
  let promise = outlines.get(area);
  if (!promise) {
    promise = readOutline(area).catch((error: unknown) => {
      outlines.delete(area);
      throw error;
    });
    outlines.set(area, promise);
  }
  return promise;
}
