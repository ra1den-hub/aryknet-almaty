/**
 * Turns `aryk_graph.geojson` (architecture §5.3) into an indexed EngineGraph.
 * Pure: no React, DOM or MapLibre.
 */
import type {
  ArykProps,
  EngineAryk,
  EngineGraph,
  EngineNode,
  EngineStreet,
  GraphMeta,
  LonLat,
  NodeProps,
  OutletKind,
  StreetProps,
} from './types';
import { OUTLET_KINDS } from './types';

export class GraphFormatError extends Error {
  override name = 'GraphFormatError';
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function fail(message: string): never {
  throw new GraphFormatError(message);
}

function req<T>(props: Json, key: string, check: (v: unknown) => v is T, where: string): T {
  const value = props[key];
  if (!check(value)) fail(`${where}: field "${key}" is missing or has a wrong type`);
  return value;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const isLonLat = (v: unknown): v is LonLat => Array.isArray(v) && v.length >= 2 && isNum(v[0]) && isNum(v[1]);

function oneOf<T extends string>(values: readonly T[]) {
  return (v: unknown): v is T => typeof v === 'string' && (values as readonly string[]).includes(v);
}

function lineCoords(geometry: unknown, where: string): LonLat[] {
  if (!isObject(geometry) || geometry.type !== 'LineString' || !Array.isArray(geometry.coordinates)) {
    fail(`${where}: expected a LineString geometry`);
  }
  const coords = geometry.coordinates;
  if (coords.length < 2 || !coords.every(isLonLat)) fail(`${where}: bad LineString coordinates`);
  return coords.map((c) => [c[0], c[1]] as LonLat);
}

function pointCoords(geometry: unknown, where: string): LonLat {
  if (!isObject(geometry) || geometry.type !== 'Point' || !isLonLat(geometry.coordinates)) {
    fail(`${where}: expected a Point geometry`);
  }
  const [lon, lat] = geometry.coordinates;
  return [lon, lat];
}

/** `inlet_fraction`: absent or null → runtime value; otherwise a number within 0..1 (as in Python). */
function inletFraction(props: Json, where: string): number | null {
  const value = props.inlet_fraction;
  if (value === undefined || value === null) return null;
  if (!isNum(value) || value < 0 || value > 1) fail(`${where}: inlet_fraction must be within 0..1`);
  return value;
}

/** `outlet_kind` is set exactly on outlets; an outlet without it is `boundary` (the pilot). */
function outletKind(props: Json, isOutlet: boolean, where: string): OutletKind | null {
  const raw = props.outlet_kind;
  let kind: OutletKind | null;
  if (raw === undefined || raw === null || raw === '') kind = isOutlet ? 'boundary' : null;
  else if (oneOf(OUTLET_KINDS)(raw)) kind = raw;
  else fail(`${where}: bad outlet_kind ${JSON.stringify(raw)}`);
  if ((kind !== null) !== isOutlet) fail(`${where}: outlet_kind must be set exactly on outlets`);
  return kind;
}

function parseNode(props: Json, geometry: unknown): EngineNode {
  const where = `node ${String(props.id)}`;
  const isOutlet = req(props, 'is_outlet', isBool, where);
  const assumed = props.assumed_capacity_lps;
  if (assumed !== undefined && assumed !== null && (!isNum(assumed) || assumed < 0)) fail(`${where}: bad assumed_capacity_lps`);
  const node: NodeProps = {
    kind: 'node',
    id: req(props, 'id', isStr, where),
    elev_m: req(props, 'elev_m', isNum, where),
    order: req(props, 'order', isNum, where),
    label: req(props, 'label', isStr, where),
    ...(isStr(props.label_kk) ? { label_kk: props.label_kk } : {}),
    streets: req(props, 'streets', isStrArr, where),
    catchment_m2: req(props, 'catchment_m2', isNum, where),
    is_outlet: isOutlet,
    outlet_capacity_lps: req(props, 'outlet_capacity_lps', isNum, where),
    is_sink: req(props, 'is_sink', isBool, where),
    surface_to: req(props, 'surface_to', isStrOrNull, where),
    inlet_fraction: inletFraction(props, where),
    outlet_kind: outletKind(props, isOutlet, where),
    assumed_capacity_lps: isNum(assumed) ? assumed : 0,
    ...(isStr(props.river) ? { river: props.river } : {}),
    ...(isStr(props.river_link) ? { river_link: props.river_link } : {}),
    ...(oneOf(['osm', 'generated'] as const)(props.source) ? { source: props.source } : {}),
  };
  const [lon, lat] = pointCoords(geometry, where);
  return { ...node, lon, lat };
}

function parseAryk(props: Json, geometry: unknown): EngineAryk {
  const where = `aryk ${String(props.id)}`;
  const aryk: ArykProps = {
    kind: 'aryk',
    id: req(props, 'id', isStr, where),
    from: req(props, 'from', isStr, where),
    to: req(props, 'to', isStr, where),
    street: req(props, 'street', isStr, where),
    street_kk: isStr(props.street_kk) ? props.street_kk : req(props, 'street', isStr, where),
    side: req(props, 'side', oneOf(['left', 'right'] as const), where),
    width_class: req(props, 'width_class', oneOf(['narrow', 'medium', 'wide'] as const), where),
    type: req(props, 'type', oneOf(['open', 'pipe', 'concreted'] as const), where),
    base_capacity_lps: req(props, 'base_capacity_lps', isNum, where),
    k_clog: req(props, 'k_clog', isNum, where),
    source: req(props, 'source', oneOf(['osm', 'generated'] as const), where),
    length_m: req(props, 'length_m', isNum, where),
    slope: req(props, 'slope', isNum, where),
  };
  return { ...aryk, coords: lineCoords(geometry, where) };
}

function parseStreet(props: Json, geometry: unknown): EngineStreet {
  const where = `street ${String(props.id)}`;
  const street: StreetProps = {
    kind: 'street',
    id: req(props, 'id', isStr, where),
    a: req(props, 'a', isStr, where),
    b: req(props, 'b', isStr, where),
    name: req(props, 'name', isStr, where),
    ...(isStr(props.name_kk) ? { name_kk: props.name_kk } : {}),
    highway: req(props, 'highway', isStr, where),
    length_m: req(props, 'length_m', isNum, where),
  };
  return { ...street, coords: lineCoords(geometry, where) };
}

const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Parses and indexes the graph; throws GraphFormatError on contract violations. */
export function indexGraph(raw: unknown): EngineGraph {
  if (!isObject(raw) || raw.type !== 'FeatureCollection' || !Array.isArray(raw.features)) {
    fail('graph: expected a GeoJSON FeatureCollection');
  }
  const meta = (isObject(raw.meta) ? raw.meta : {}) as GraphMeta;

  const nodes: EngineNode[] = [];
  const aryks: EngineAryk[] = [];
  const streets: EngineStreet[] = [];
  for (const feature of raw.features) {
    if (!isObject(feature) || !isObject(feature.properties)) fail('graph: feature without properties');
    const props = feature.properties;
    switch (props.kind) {
      case 'node':
        nodes.push(parseNode(props, feature.geometry));
        break;
      case 'aryk':
        aryks.push(parseAryk(props, feature.geometry));
        break;
      case 'street':
        streets.push(parseStreet(props, feature.geometry));
        break;
      default:
        // Unknown kinds are ignored on purpose: the format may grow.
        break;
    }
  }

  nodes.sort((a, b) => a.order - b.order || byId(a, b));
  aryks.sort(byId);
  streets.sort(byId);

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const arykById = new Map(aryks.map((a) => [a.id, a]));
  const streetById = new Map(streets.map((s) => [s.id, s]));
  if (nodeById.size !== nodes.length) fail('graph: duplicate node ids');
  if (arykById.size !== aryks.length) fail('graph: duplicate aryk ids');

  const outgoing = new Map<string, EngineAryk[]>(nodes.map((n) => [n.id, []]));
  for (const aryk of aryks) {
    const from = nodeById.get(aryk.from);
    const to = nodeById.get(aryk.to);
    if (!from || !to) fail(`aryk ${aryk.id}: unknown endpoint`);
    if (from.order >= to.order) fail(`aryk ${aryk.id}: must go from lower to higher order`);
    outgoing.get(aryk.from)?.push(aryk); // aryks are already sorted by id
  }
  for (const node of nodes) {
    if (node.surface_to === null) continue;
    const target = nodeById.get(node.surface_to);
    if (!target) fail(`node ${node.id}: unknown surface_to ${node.surface_to}`);
    // The single pass of §6.1 only works if surface water also flows "forward".
    if (target.order <= node.order) fail(`node ${node.id}: surface_to must have a higher order`);
  }

  return { meta, nodes, nodeById, aryks, arykById, outgoing, streets, streetById };
}
