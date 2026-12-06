/**
 * TEMPORARY development graph — used only while `data/aryk_graph.geojson` does not exist.
 * A regular street grid over the pilot bbox, built with the rules of architecture §5.2
 * (order by elevation, edges by order, surface receiver = steepest lower neighbour,
 * Manning capacities). Inner street names are placeholders on purpose: no invented geography.
 * Delete together with the fallback in src/data/dataset.ts once Miku's data lands.
 */
import type { BackgroundCollection, Scenario } from '../data/types';

type Highway = 'primary' | 'secondary' | 'tertiary' | 'residential';

interface Line {
  name: string;
  name_kk: string;
  highway: Highway;
  at: number;
}

const COLUMNS: Line[] = [
  { name: 'Назарбаева', name_kk: 'Назарбаев', highway: 'primary', at: 76.9462 },
  { name: 'Улица А (демо)', name_kk: 'А көшесі (демо)', highway: 'tertiary', at: 76.9491 },
  { name: 'Улица Б (демо)', name_kk: 'Б көшесі (демо)', highway: 'secondary', at: 76.9521 },
  { name: 'Улица В (демо)', name_kk: 'В көшесі (демо)', highway: 'tertiary', at: 76.9551 },
  { name: 'Достык', name_kk: 'Достық', highway: 'primary', at: 76.9579 },
];

const ROWS: Line[] = [
  { name: 'Сатпаева', name_kk: 'Сәтбаев', highway: 'secondary', at: 43.2388 },
  { name: 'Абая', name_kk: 'Абай', highway: 'primary', at: 43.2412 },
  { name: 'Улица 1 (демо)', name_kk: '1-көше (демо)', highway: 'residential', at: 43.2437 },
  { name: 'Улица 2 (демо)', name_kk: '2-көше (демо)', highway: 'tertiary', at: 43.2462 },
  { name: 'Улица 3 (демо)', name_kk: '3-көше (демо)', highway: 'residential', at: 43.2487 },
  { name: 'Кабанбай батыра', name_kk: 'Қабанбай батыр', highway: 'secondary', at: 43.2512 },
];

const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LON = 111_320 * Math.cos((43.245 * Math.PI) / 180);

const MANNING = {
  n: { open: 0.02, concreted: 0.015, pipe: 0.013 },
  width_m: { narrow: 0.3, medium: 0.4, wide: 0.6 },
  depth_m: { narrow: 0.25, medium: 0.3, wide: 0.4 },
  min_slope: 0.003,
} as const;
const PIPE_CAP = { narrow: 120, medium: 250, wide: 500 } as const;
const OUTLET_CAP = 420;
const CATCHMENT_M2 = 5500;
const SIDE_OFFSET_M = 7;

type Width = 'narrow' | 'medium' | 'wide';
type ArykType = 'open' | 'pipe' | 'concreted';

const widthOf = (h: Highway): Width => (h === 'primary' || h === 'secondary' ? 'wide' : h === 'tertiary' ? 'medium' : 'narrow');
const sidesOf = (h: Highway): ('left' | 'right')[] => (h === 'residential' ? ['right'] : ['left', 'right']);
const isMajor = (h: Highway) => h === 'primary' || h === 'secondary';

function manning(width: Width, type: ArykType, slope: number): number {
  const b = MANNING.width_m[width];
  const h = MANNING.depth_m[width];
  const r = (b * h) / (b + 2 * h);
  const s = Math.max(slope, MANNING.min_slope);
  const q = (1 / MANNING.n[type]) * b * h * r ** (2 / 3) * Math.sqrt(s) * 1000;
  return type === 'pipe' ? Math.min(q, PIPE_CAP[width]) : q;
}

function dist(a: [number, number], b: [number, number]): number {
  return Math.hypot((a[0] - b[0]) * M_PER_DEG_LON, (a[1] - b[1]) * M_PER_DEG_LAT);
}

function offsetLine(a: [number, number], b: [number, number], side: 'left' | 'right'): [number, number][] {
  const dx = (b[0] - a[0]) * M_PER_DEG_LON;
  const dy = (b[1] - a[1]) * M_PER_DEG_LAT;
  const len = Math.hypot(dx, dy) || 1;
  const sign = side === 'left' ? 1 : -1;
  const ox = ((-dy / len) * SIDE_OFFSET_M * sign) / M_PER_DEG_LON;
  const oy = ((dx / len) * SIDE_OFFSET_M * sign) / M_PER_DEG_LAT;
  // pull the ends in a little so parallel aryks do not touch at crossings
  const t = Math.min(0.12, 9 / len);
  const lerp = (p: number): [number, number] => [a[0] + (b[0] - a[0]) * p + ox, a[1] + (b[1] - a[1]) * p + oy];
  return [lerp(t), lerp(1 - t)];
}

const pad = (n: number) => String(n).padStart(3, '0');

export function buildMockGraph(): unknown {
  // Elevation: 2 % slope south → north plus deterministic noise of a few cm.
  const raw = ROWS.flatMap((row, r) =>
    COLUMNS.map((col, c) => ({
      r,
      c,
      lon: col.at,
      lat: row.at,
      elev: 820 - (row.at - ROWS[0]!.at) * M_PER_DEG_LAT * 0.02 + ((r * 7 + c * 3) % 5) * 0.04,
    })),
  );
  const sorted = [...raw].sort((a, b) => b.elev - a.elev || a.lat - b.lat || a.lon - b.lon);
  const order = new Map(sorted.map((p, i) => [`${p.r}:${p.c}`, i]));
  const ids = new Map([...raw].sort((a, b) => a.lat - b.lat || a.lon - b.lon).map((p, i) => [`${p.r}:${p.c}`, `n${pad(i + 1)}`]));
  const key = (r: number, c: number) => `${r}:${c}`;
  const nodeAt = (r: number, c: number) => raw.find((p) => p.r === r && p.c === c)!;

  interface Seg {
    a: { r: number; c: number };
    b: { r: number; c: number };
    line: Line;
  }
  const segs: Seg[] = [];
  ROWS.forEach((row, r) => COLUMNS.slice(1).forEach((_, i) => segs.push({ a: { r, c: i }, b: { r, c: i + 1 }, line: row })));
  COLUMNS.forEach((col, c) => ROWS.slice(1).forEach((_, i) => segs.push({ a: { r: i, c }, b: { r: i + 1, c }, line: col })));

  const neighbours = new Map<string, { k: string; slope: number; ord: number }[]>();
  const features: unknown[] = [];
  const aryks: unknown[] = [];
  const streets: unknown[] = [];

  for (const s of segs) {
    const pa = nodeAt(s.a.r, s.a.c);
    const pb = nodeAt(s.b.r, s.b.c);
    const ka = key(pa.r, pa.c);
    const kb = key(pb.r, pb.c);
    const len = dist([pa.lon, pa.lat], [pb.lon, pb.lat]);
    const [from, to] = (order.get(ka) ?? 0) < (order.get(kb) ?? 0) ? [pa, pb] : [pb, pa];
    const slope = Math.abs(pa.elev - pb.elev) / len;
    for (const [x, y] of [
      [ka, kb],
      [kb, ka],
    ] as const) {
      const ex = raw.find((p) => key(p.r, p.c) === x)!;
      const ey = raw.find((p) => key(p.r, p.c) === y)!;
      const list = neighbours.get(x) ?? [];
      list.push({ k: y, slope: (ex.elev - ey.elev) / len, ord: order.get(y) ?? 0 });
      neighbours.set(x, list);
    }
    const idA = ids.get(ka)!;
    const idB = ids.get(kb)!;
    const [sa, sb] = idA < idB ? [idA, idB] : [idB, idA];
    streets.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[pa.lon, pa.lat], [pb.lon, pb.lat]] },
      properties: { kind: 'street', id: `s_${sa}_${sb}`, a: sa, b: sb, name: s.line.name, highway: s.line.highway, length_m: len },
    });
    // The end node is crossed by a major street running the other way → pipe under the road.
    const toKey = key(to.r, to.c);
    const crossing = s.a.r === s.b.r ? COLUMNS[to.c]! : ROWS[to.r]!;
    const width = widthOf(s.line.highway);
    for (const side of sidesOf(s.line.highway)) {
      const type: ArykType = isMajor(crossing.highway) ? 'pipe' : s.line.highway === 'primary' ? 'concreted' : 'open';
      const fromId = ids.get(key(from.r, from.c))!;
      const toId = ids.get(toKey)!;
      aryks.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: offsetLine([from.lon, from.lat], [to.lon, to.lat], side) },
        properties: {
          kind: 'aryk',
          id: `a_${fromId}_${toId}_${side === 'left' ? 'L' : 'R'}`,
          from: fromId,
          to: toId,
          street: s.line.name,
          street_kk: s.line.name_kk,
          side,
          width_class: width,
          type,
          base_capacity_lps: manning(width, type, slope),
          k_clog: 0,
          // a deterministic third of the network pretends to be confirmed by OSM
          source: (from.r + from.c + (side === 'left' ? 1 : 0)) % 3 === 0 ? 'osm' : 'generated',
          length_m: len,
          slope,
        },
      });
    }
  }

  const nodes = sorted.map((p) => {
    const k = key(p.r, p.c);
    const isOutlet = p.r === ROWS.length - 1;
    const lower = (neighbours.get(k) ?? []).filter((n) => n.slope > 0).sort((a, b) => b.slope - a.slope || a.ord - b.ord);
    const surfaceTo = isOutlet || lower.length === 0 ? null : ids.get(lower[0]!.k)!;
    return {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: {
        kind: 'node',
        id: ids.get(k)!,
        elev_m: p.elev,
        order: order.get(k)!,
        label: `${ROWS[p.r]!.name} × ${COLUMNS[p.c]!.name}`,
        streets: [ROWS[p.r]!.name, COLUMNS[p.c]!.name],
        catchment_m2: CATCHMENT_M2,
        is_outlet: isOutlet,
        outlet_capacity_lps: isOutlet ? OUTLET_CAP : 0,
        is_sink: !isOutlet && surfaceTo === null,
        surface_to: surfaceTo,
      },
    };
  });

  const byId = (a: { properties: { id: string } }, b: { properties: { id: string } }) =>
    a.properties.id < b.properties.id ? -1 : 1;
  features.push(...nodes, ...(aryks as never[]).sort(byId), ...(streets as never[]).sort(byId));
  return {
    type: 'FeatureCollection',
    meta: {
      area: 'pilot',
      bbox: [76.9455, 43.2383, 76.9585, 43.2518],
      area_m2: 0,
      osm_base: 'frontend dev mock — not real data',
      elevation_source: 'synthetic',
      params_version: '1',
    },
    features,
  };
}

/** Grid streets extended beyond the frame, a few minor lanes and a schematic river. */
export function buildMockBackground(): BackgroundCollection {
  const features: BackgroundCollection['features'] = [];
  const [w, s, e, n] = [76.936, 43.232, 76.968, 43.258];
  for (const col of COLUMNS) {
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[col.at, s], [col.at, n]] }, properties: { kind: 'street', highway: col.highway, name: col.name } });
  }
  for (const row of ROWS) {
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[w, row.at], [e, row.at]] }, properties: { kind: 'street', highway: row.highway, name: row.name } });
  }
  for (let lon = 76.9385; lon < e; lon += 0.0015) {
    if (COLUMNS.some((c) => Math.abs(c.at - lon) < 0.0008)) continue;
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[lon, s], [lon, n]] }, properties: { kind: 'street', highway: 'service' } });
  }
  for (let lat = 43.2335; lat < n; lat += 0.00125) {
    if (ROWS.some((r) => Math.abs(r.at - lat) < 0.0006)) continue;
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[w, lat], [e, lat]] }, properties: { kind: 'street', highway: 'service' } });
  }
  const river: [number, number][] = [];
  for (let lat = s; lat <= n; lat += 0.001) river.push([76.9618 + Math.sin((lat - s) * 900) * 0.0007, lat]);
  features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: river }, properties: { kind: 'river', name: 'Малая Алматинка (схема)' } });
  return { type: 'FeatureCollection', features };
}

/** Node whose blocked outflow creates a new zone at 35 mm/h in this mock (found by search). */
export const MOCK_CLOG_NODE_LABEL = 'Абая × Улица А (демо)';

/**
 * In the mock both sides of one street are clogged: a single side just shifts its water to the
 * twin aryk. The real `scenarios.json` (Miku) picks one edge after calibration.
 */
export function mockScenarios(clogEdgeIds: string[]): Scenario[] {
  const clog = Object.fromEntries(clogEdgeIds.map((id) => [id, 0.9]));
  return [
    { id: 'clean_10', title_key: 'scenario.clean_10', rain_mm_h: 10, duration_min: 30, clog: {} },
    { id: 'clean_35', title_key: 'scenario.clean_35', rain_mm_h: 35, duration_min: 30, clog: {} },
    { id: 'clog_south_35', title_key: 'scenario.clog_south_35', rain_mm_h: 35, duration_min: 30, clog },
    { id: 'clean_60', title_key: 'scenario.clean_60', rain_mm_h: 60, duration_min: 30, clog: {} },
  ];
}
