/**
 * Local MapLibre style (architecture §8, DESIGN.md §4): needs no network, sprites or glyphs.
 * The city basemap (OpenFreeMap vector tiles, `cityBasemap.ts`) is the only remote source; it is
 * added *under* this style after the first frame, as an enhancement.
 */
import type {
  ExpressionSpecification,
  LayerSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString, Point, Polygon } from 'geojson';
import type { AreaOutline, AreaTraits, BackgroundCollection, BuildingCollection } from '../data/types';
import type { EngineGraph, LonLat, OutletKind } from '../engine/types';
import { LOAD_STOPS, loadStopColors, type MapTokens } from './mapTokens';

export const SRC = {
  background: 'bg',
  mask: 'mask',
  frame: 'frame',
  streets: 'graph-streets',
  /** surface links with street_id = null: straight node-to-node lines, rebuilt per result */
  directWater: 'surface-direct',
  buildings: 'buildings',
  aryks: 'graph-aryks',
  /** dense area: only the edges with load ≥ 0.6, drawn over the rest (line-sort-key cannot read feature-state) */
  hotAryks: 'graph-aryks-hot',
  outlets: 'outlets',
  neighbours: 'neighbours',
  /** dense area: zones without a DOM marker, rebuilt per result and view */
  zoneCircles: 'zone-circles',
} as const;

export const LAYER = {
  buildings: 'buildings-fill',
  buildingsOutline: 'buildings-outline',
  bgMinor: 'bg-street-minor',
  bgMajor: 'bg-street-major',
  river: 'bg-river',
  mask: 'outside-mask',
  frame: 'area-frame',
  frameCorners: 'area-frame-corners',
  outline: 'area-outline',
  neighbours: 'neighbour-outline',
  roadWater: 'road-water',
  roadWaterDirect: 'road-water-direct',
  glow: 'aryk-glow',
  culprit: 'aryk-culprit',
  selected: 'aryk-selected',
  osm: 'aryk-osm',
  generated: 'aryk-generated',
  generatedSolid: 'aryk-generated-solid',
  hot: 'aryk-hot',
  chevrons: 'aryk-chevrons',
  outletRiver: 'outlet-river',
  outletBoundary: 'outlet-boundary',
  outletCollector: 'outlet-collector',
  zoneCircles: 'zone-circles',
  hit: 'aryk-hit',
} as const;

export const CHEVRON_IMAGE = 'aryk-chevron';

/** Outlet symbol images (DESIGN.md §10.2), drawn on a canvas and registered on demand. */
export const OUTLET_IMAGE: Record<OutletKind, string> = {
  river: 'outlet-river',
  collector: 'outlet-collector',
  boundary: 'outlet-boundary',
};

/** DESIGN.md §10.5: in a dense area particles, chevrons and the full §4.1 look start here. */
export const DENSE_DETAIL_ZOOM = 14;
/** Load from which an edge counts as "hot" (yellow and red): drawn over the calm network. */
export const HOT_LOAD = 0.6;

/** The three outlet layers (§10.2 table): own min zoom and overlap rule each. */
export const OUTLET_LAYERS: readonly string[] = [LAYER.outletRiver, LAYER.outletBoundary, LAYER.outletCollector];
const OUTLET_LAYER_SPEC: { id: string; kind: OutletKind; minzoom: number; overlap: boolean }[] = [
  { id: LAYER.outletCollector, kind: 'collector', minzoom: 13.5, overlap: false },
  { id: LAYER.outletBoundary, kind: 'boundary', minzoom: 12.5, overlap: true },
  { id: LAYER.outletRiver, kind: 'river', minzoom: 12, overlap: true },
];

/** OSM `highway` values drawn as major streets; OpenMapTiles `transportation.class` uses the same names. */
export const MAJOR_HIGHWAYS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'];

/** Street line widths (DESIGN.md §4.6), shared by the local streets and the city basemap roads. */
export const STREET_WIDTH = {
  minor: ['interpolate', ['linear'], ['zoom'], 14, 1, 17, 3],
  major: ['interpolate', ['linear'], ['zoom'], 14, 1.5, 17, 5],
} satisfies Record<string, ExpressionSpecification>;

/** River line paint, shared by the local river and the basemap waterways. */
export const riverPaint = (t: MapTokens) => ({
  'line-color': t['--water-idle'],
  'line-opacity': 0.5,
  'line-width': ['interpolate', ['linear'], ['zoom'], 13, 2, 17, 8] as ExpressionSpecification,
});

/** DESIGN.md §10.2: rivers of an area with outlets are part of the drainage, a little stronger. */
const drainRiverPaint = (t: MapTokens) => ({
  'line-color': t['--water-idle'],
  'line-opacity': 0.7,
  'line-width': ['interpolate', ['linear'], ['zoom'], 12, 3, 14, 5, 17, 10] as ExpressionSpecification,
});

/** Building fill from --bg-1 (low) to --bg-2 (tall): footprints read as texture, never brighter than water. */
const BUILDING_LEVELS_TALL = 9;
export const buildingFillColor = (t: MapTokens, levels: ExpressionSpecification): ExpressionSpecification => [
  'interpolate',
  ['linear'],
  levels,
  1,
  t['--bg-1'],
  BUILDING_LEVELS_TALL,
  t['--bg-2'],
];
export const BUILDING_FILL_OPACITY = 0.9;

/** Outside-area mask: the local schema alone, or over the city basemap (lighter, so the city reads). */
export const MASK_OPACITY = { local: 0.7, city: 0.5 } as const;

const loadExpr: ExpressionSpecification = ['coalesce', ['feature-state', 'load'], 0];
const isOn = (key: string): ExpressionSpecification => ['boolean', ['feature-state', key], false];

function loadColor(t: MapTokens): ExpressionSpecification {
  const colors = loadStopColors(t);
  const stops = LOAD_STOPS.flatMap((s, i) => [s, colors[i] as string]);
  return ['interpolate', ['linear'], loadExpr, ...stops] as ExpressionSpecification;
}

/** DESIGN.md §4.1 width table (px) by width_class and zoom, with optional extra px. */
const WIDTHS: Record<12 | 14 | 16 | 18, [number, number, number]> = {
  12: [1, 1.5, 2],
  14: [1.5, 2.25, 3],
  16: [2.5, 3.5, 5],
  18: [4, 6, 8],
};

/** DESIGN.md §10.5: thinner lines on the overview of a dense area; from z14 the same as §4.1. */
const DENSE_WIDTHS: Record<11 | 12 | 13 | 14 | 16 | 18, [number, number, number]> = {
  11: [0.5, 0.75, 1.25],
  12: [0.6, 1, 1.5],
  13: [0.9, 1.4, 2.1],
  14: [1.5, 2.25, 3],
  16: [2.5, 3.5, 5],
  18: [4, 6, 8],
};

function arykWidth(scale = 1, extra: ExpressionSpecification | number = 0, dense = false, load: ExpressionSpecification | null = null): ExpressionSpecification {
  // hover is a feature state; the hot layer has no hover (its source is rebuilt per result)
  const hoverAdd: ExpressionSpecification | number = load ? 0 : ['case', isOn('hover'), 1.5, 0];
  const table: Record<number, [number, number, number]> = dense ? DENSE_WIDTHS : WIDTHS;
  const stops = Object.keys(table).map(Number).flatMap((z) => {
    const [n, m, w] = table[z] as [number, number, number];
    const base: ExpressionSpecification = ['match', ['get', 'width_class'], 'narrow', n, 'medium', m, w];
    return [z, ['+', ['*', base, scale], hoverAdd, extra]];
  });
  return ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as ExpressionSpecification;
}

type Ring = LonLat[];

/** Signed area > 0 ⇔ counter-clockwise (lon/lat plane). */
function isCounterClockwise(ring: Ring): boolean {
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1] as LonLat;
    const b = ring[i] as LonLat;
    sum += (b[0] - a[0]) * (b[1] + a[1]);
  }
  return sum < 0;
}

function maskCollection(ring: Ring): FeatureCollection<Polygon> {
  const world: LonLat[] = [
    [-180, -85],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ];
  return {
    type: 'FeatureCollection',
    // holes must wind clockwise
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [world, isCounterClockwise(ring) ? [...ring].reverse() : ring] } }],
  };
}

const CORNER_SHARE = 0.07;

/** Dashed frame plus solid corner ticks running a short way along both adjacent sides. */
function frameCollection(ring: Ring): FeatureCollection<LineString> {
  const pts = ring.slice(0, -1);
  const lerp = (a: LonLat, b: LonLat, f: number): LonLat => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  const corners: Feature<LineString>[] = pts.map((p, i) => {
    const prev = pts[(i - 1 + pts.length) % pts.length] as LonLat;
    const next = pts[(i + 1) % pts.length] as LonLat;
    return {
      type: 'Feature',
      properties: { part: 'corner' },
      geometry: { type: 'LineString', coordinates: [lerp(p, prev, CORNER_SHARE), p, lerp(p, next, CORNER_SHARE)] },
    };
  });
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: { part: 'frame' }, geometry: { type: 'LineString', coordinates: ring } }, ...corners],
  };
}

export const EMPTY_LINES: FeatureCollection<LineString> = { type: 'FeatureCollection', features: [] };

function graphStreets(graph: EngineGraph): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: graph.streets.map((s) => ({
      type: 'Feature',
      properties: { id: s.id, name: s.name, highway: s.highway },
      geometry: { type: 'LineString', coordinates: s.coords },
    })),
  };
}

function graphAryks(graph: EngineGraph): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: graph.aryks.map((a) => ({
      type: 'Feature',
      properties: { id: a.id, width_class: a.width_class, source: a.source, type: a.type },
      geometry: { type: 'LineString', coordinates: a.coords },
    })),
  };
}

const isMajor: ExpressionSpecification = ['in', ['get', 'highway'], ['literal', MAJOR_HIGHWAYS]];

/** Outlet nodes as points for the symbol layer (area with outlets only). */
export function outletPoints(graph: EngineGraph): FeatureCollection<Point> {
  return {
    type: 'FeatureCollection',
    features: graph.nodes
      .filter((n) => n.outlet_kind !== null)
      .map((n) => ({
        type: 'Feature',
        properties: { id: n.id, kind: n.outlet_kind },
        geometry: { type: 'Point', coordinates: [n.lon, n.lat] },
      })),
  };
}

export function outlineLines(rings: readonly Ring[]): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: rings.map((ring) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } })),
  };
}

export const EMPTY_POINTS: FeatureCollection<Point> = { type: 'FeatureCollection', features: [] };

export interface StyleOptions {
  graph: EngineGraph;
  background: BackgroundCollection;
  buildings: BuildingCollection | null;
  outline: AreaOutline;
  traits: Pick<AreaTraits, 'drains' | 'dense'>;
  tokens: MapTokens;
  reducedMotion: boolean;
}

/**
 * Orange road water (DESIGN.md §4.2): width and opacity grow with the normalised flow `qn` 0–1.
 * Dense area below z14 (§10.5): at least 2 px and opacity 0.7, so it does not drown in the network.
 */
function roadWaterPaint(t: MapTokens, qn: ExpressionSpecification, dense: boolean) {
  const width = (k: number): ExpressionSpecification => ['*', k, ['+', 3, ['*', 15, qn]]];
  const atLeast2 = (w: ExpressionSpecification): ExpressionSpecification => ['max', 2, w];
  return {
    'line-color': t['--road'],
    'line-blur': 2,
    'line-opacity': (dense
      ? ['step', ['zoom'], ['case', ['>', qn, 0], 0.7, 0], DENSE_DETAIL_ZOOM, ['case', ['>', qn, 0], 0.55, 0]]
      : ['case', ['>', qn, 0], 0.55, 0]) as ExpressionSpecification,
    'line-width': (dense
      ? ['interpolate', ['linear'], ['zoom'], 11, atLeast2(width(0.5)), 13, atLeast2(width(0.5)), 15, width(1), 17, width(2)]
      : ['interpolate', ['linear'], ['zoom'], 13, width(0.5), 15, width(1), 17, width(2)]) as ExpressionSpecification,
  };
}

/** DESIGN.md §10.5: calm network fades into the background on the overview, problems stay bright. */
function denseOpacity(load: ExpressionSpecification, factor: number): ExpressionSpecification {
  const at = (dry: number, low: number, mid: number): ExpressionSpecification => ['*', factor, ['step', load, dry, 0.01, low, 0.6, mid, 0.85, 1]];
  return ['interpolate', ['linear'], ['zoom'], 12, at(0.3, 0.45, 0.75), 13, at(0.6, 0.7, 0.9), 14, factor];
}

/** Dense area below z14: glow only on edges with load ≥ 0.85, else 1500 halos turn into fog. */
function glowOpacity(dense: boolean): ExpressionSpecification {
  const full: ExpressionSpecification = ['case', ['>=', loadExpr, 1], 0.5, 0.25];
  if (!dense) return full;
  return ['step', ['zoom'], ['case', ['>=', loadExpr, 0.85], 0.5, 0], DENSE_DETAIL_ZOOM, full];
}


export function buildStyle({ graph, background, buildings, outline, traits, tokens: t, reducedMotion }: StyleOptions): StyleSpecification {
  const color = loadColor(t);
  const ring = outline.ring;
  const { dense, drains } = traits;
  const layers: LayerSpecification[] = [
    { id: 'background', type: 'background', paint: { 'background-color': t['--bg-0'] } },
  ];
  if (buildings) {
    layers.push(
      {
        id: LAYER.buildings,
        type: 'fill',
        source: SRC.buildings,
        paint: {
          'fill-color': buildingFillColor(t, ['coalesce', ['get', 'levels'], 1]),
          'fill-opacity': BUILDING_FILL_OPACITY,
        },
      },
      {
        id: LAYER.buildingsOutline,
        type: 'line',
        source: SRC.buildings,
        minzoom: 14.5,
        paint: { 'line-color': t['--bg-2'], 'line-width': 0.75 },
      },
    );
  }
  layers.push(
    { id: LAYER.mask, type: 'fill', source: SRC.mask, paint: { 'fill-color': t['--map-outside'], 'fill-opacity': MASK_OPACITY.local } },
    {
      id: LAYER.river,
      type: 'line',
      source: SRC.background,
      filter: ['==', ['get', 'kind'], 'river'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: drains ? drainRiverPaint(t) : riverPaint(t),
    },
    {
      id: LAYER.bgMinor,
      type: 'line',
      source: SRC.background,
      filter: ['all', ['!=', ['get', 'kind'], 'river'], ['!', isMajor]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t['--map-street-minor'], 'line-width': STREET_WIDTH.minor },
    },
    {
      id: LAYER.bgMajor,
      type: 'line',
      source: SRC.background,
      filter: ['all', ['!=', ['get', 'kind'], 'river'], isMajor],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t['--map-street-major'], 'line-width': STREET_WIDTH.major },
    },
    // a neighbouring area's outline (DESIGN.md §10.4): solid and dim, under the active outline
    {
      id: LAYER.neighbours,
      type: 'line',
      source: SRC.neighbours,
      layout: { 'line-join': 'round' },
      paint: { 'line-color': t['--map-frame'], 'line-width': 1, 'line-opacity': 0.8 },
    },
  );
  if (outline.kind === 'frame') {
    layers.push(
      {
        id: LAYER.frame,
        type: 'line',
        source: SRC.frame,
        filter: ['==', ['get', 'part'], 'frame'],
        paint: { 'line-color': t['--map-frame'], 'line-width': 1, 'line-dasharray': [4, 4] },
      },
      {
        id: LAYER.frameCorners,
        type: 'line',
        source: SRC.frame,
        filter: ['==', ['get', 'part'], 'corner'],
        paint: { 'line-color': t['--map-frame'], 'line-width': 2 },
      },
    );
  } else {
    // §10.4: an 18 km² polygon needs --line-control (4.2:1); --map-frame would get lost
    layers.push({
      id: LAYER.frame,
      type: 'line',
      source: SRC.frame,
      filter: ['==', ['get', 'part'], 'frame'],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': t['--line-control'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 13, 1.5, 16, 2],
        'line-dasharray': [4, 4],
      },
    });
  }
  const hotLoad: ExpressionSpecification = ['coalesce', ['get', 'load'], 0];
  layers.push(
    {
      id: LAYER.roadWater,
      type: 'line',
      source: SRC.streets,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: roadWaterPaint(t, ['coalesce', ['feature-state', 'qn'], 0], dense),
    },
    {
      id: LAYER.roadWaterDirect,
      type: 'line',
      source: SRC.directWater,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: roadWaterPaint(t, ['coalesce', ['get', 'qn'], 0], dense),
    },
    {
      id: LAYER.glow,
      type: 'line',
      source: SRC.aryks,
      filter: ['==', ['get', 'source'], 'osm'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': color,
        'line-width': arykWidth(3, 0, dense),
        'line-blur': 4,
        'line-opacity': glowOpacity(dense),
      },
    },
    {
      id: LAYER.culprit,
      type: 'line',
      source: SRC.aryks,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': t['--road'],
        'line-width': arykWidth(1, 8, dense),
        'line-opacity': ['case', isOn('culprit'), 0.85, 0],
      },
    },
    {
      id: LAYER.selected,
      type: 'line',
      source: SRC.aryks,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': t['--text-1'],
        'line-width': arykWidth(1, 6, dense),
        'line-opacity': ['case', isOn('selected'), 0.9, 0],
      },
    },
    {
      id: LAYER.osm,
      type: 'line',
      source: SRC.aryks,
      filter: ['==', ['get', 'source'], 'osm'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': arykWidth(1, 0, dense), ...(dense ? { 'line-opacity': denseOpacity(loadExpr, 1) } : {}) },
    },
  );
  if (dense) {
    // §10.5: a 0.6 px dash is noise; below z13.5 the "generated" line is solid, the legend keeps the dash
    layers.push(
      {
        id: LAYER.generatedSolid,
        type: 'line',
        source: SRC.aryks,
        maxzoom: 13.5,
        filter: ['!=', ['get', 'source'], 'osm'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': color, 'line-width': arykWidth(1, 0, true), 'line-opacity': denseOpacity(loadExpr, 0.8) },
      },
      {
        id: LAYER.generated,
        type: 'line',
        source: SRC.aryks,
        minzoom: 13.5,
        filter: ['!=', ['get', 'source'], 'osm'],
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: { 'line-color': color, 'line-width': arykWidth(1, 0, true), 'line-opacity': denseOpacity(loadExpr, 0.8), 'line-dasharray': [2, 1.5] },
      },
      {
        // yellow and red edges over the calm ones (§10.5 line-sort-key = load)
        id: LAYER.hot,
        type: 'line',
        source: SRC.hotAryks,
        layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': hotLoad },
        paint: {
          'line-color': ['interpolate', ['linear'], hotLoad, ...LOAD_STOPS.flatMap((stop, i) => [stop, loadStopColors(t)[i] as string])] as ExpressionSpecification,
          'line-width': arykWidth(1, 0, true, hotLoad),
        },
      },
    );
  } else {
    layers.push({
      id: LAYER.generated,
      type: 'line',
      source: SRC.aryks,
      filter: ['!=', ['get', 'source'], 'osm'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': arykWidth(), 'line-opacity': 0.8, 'line-dasharray': [2, 1.5] },
    });
  }
  if (drains) {
    // §10.2: infrastructure, not alarm — small calm symbols over the aryks, under particles and markers
    for (const spec of OUTLET_LAYER_SPEC) {
      layers.push({
        id: spec.id,
        type: 'symbol',
        source: SRC.outlets,
        minzoom: spec.minzoom,
        filter: ['==', ['get', 'kind'], spec.kind],
        layout: {
          'icon-image': OUTLET_IMAGE[spec.kind],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.75, 14, 1, 17, 1.25],
          'icon-allow-overlap': spec.overlap,
          // collectors thin themselves out (icon-padding 2); rivers and boundary outlets always show
          'icon-padding': 2,
        },
      });
    }
  }
  if (dense) {
    // §10.5: zones beyond the 12 with a DOM marker — GL circles, clickable like a chip
    layers.push({
      id: LAYER.zoneCircles,
      type: 'circle',
      source: SRC.zoneCircles,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, ['*', 0.6, ['get', 'r']], 14, ['get', 'r']],
        'circle-color': 'rgb(255 69 88 / .28)',
        'circle-stroke-color': '#FF7A88',
        'circle-stroke-width': 1,
      },
    });
  }
  layers.push(
    {
      id: LAYER.chevrons,
      type: 'symbol',
      source: SRC.aryks,
      minzoom: dense ? DENSE_DETAIL_ZOOM : 13,
      layout: {
        visibility: reducedMotion ? 'visible' : 'none',
        'symbol-placement': 'line',
        'symbol-spacing': 90,
        'icon-image': CHEVRON_IMAGE,
        'icon-size': 0.5,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-color': color, 'icon-opacity': ['case', ['>', loadExpr, 0], 0.7, 0] },
    },
    {
      id: LAYER.hit,
      type: 'line',
      source: SRC.aryks,
      // §10.5: 10 px below z14 in a dense area, or neighbouring edges overlap
      paint: { 'line-color': t['--bg-0'], 'line-opacity': 0, 'line-width': dense ? ['step', ['zoom'], 10, DENSE_DETAIL_ZOOM, 14] : 14 },
    },
  );

  return {
    version: 8,
    name: 'ArykNet local',
    sources: {
      [SRC.background]: { type: 'geojson', data: background },
      [SRC.mask]: { type: 'geojson', data: maskCollection(ring) },
      [SRC.frame]: { type: 'geojson', data: outline.kind === 'frame' ? frameCollection(ring) : outlineLines([ring]) },
      [SRC.neighbours]: { type: 'geojson', data: EMPTY_LINES },
      [SRC.streets]: { type: 'geojson', data: graphStreets(graph), promoteId: 'id' },
      [SRC.directWater]: { type: 'geojson', data: EMPTY_LINES },
      ...(buildings ? { [SRC.buildings]: { type: 'geojson' as const, data: buildings } } : {}),
      [SRC.aryks]: { type: 'geojson', data: graphAryks(graph), promoteId: 'id' },
      ...(dense ? { [SRC.hotAryks]: { type: 'geojson' as const, data: EMPTY_LINES }, [SRC.zoneCircles]: { type: 'geojson' as const, data: EMPTY_POINTS } } : {}),
      ...(drains ? { [SRC.outlets]: { type: 'geojson' as const, data: outletPoints(graph) } } : {}),
    },
    layers,
  };
}

const OUTLET_CANVAS = 40; // 20×20 CSS px at pixelRatio 2

/**
 * Outlet symbols (DESIGN.md §10.2), distinct without colour: a filled circle with a wave (river),
 * an empty dashed square (assumed street drain), a north-pointing triangle under a bar (boundary).
 */
export function outletImage(kind: OutletKind, t: MapTokens): ImageData | null {
  const canvas = document.createElement('canvas');
  canvas.width = OUTLET_CANVAS;
  canvas.height = OUTLET_CANVAS;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(2, 2); // draw in CSS px
  const c = 10;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (kind === 'river') {
    ctx.beginPath();
    ctx.arc(c, c, 6 + 1, 0, Math.PI * 2);
    ctx.fillStyle = t['--bg-0'];
    ctx.fill();
    ctx.beginPath();
    ctx.arc(c, c, 6, 0, Math.PI * 2);
    ctx.fillStyle = t['--water'];
    ctx.fill();
    ctx.beginPath();
    for (let x = -4; x <= 4; x += 0.5) {
      const y = c + 1.6 * Math.sin((x / 4) * Math.PI);
      if (x === -4) ctx.moveTo(c + x, y);
      else ctx.lineTo(c + x, y);
    }
    ctx.strokeStyle = t['--ink'];
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else if (kind === 'collector') {
    const half = 6;
    ctx.beginPath();
    ctx.roundRect(c - half, c - half, half * 2, half * 2, 2);
    ctx.setLineDash([2, 2]);
    ctx.strokeStyle = t['--water-dim'];
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else {
    // triangle: base 10, height 7, apex to the north; a 12×2 bar above it
    const path = new Path2D();
    path.moveTo(c - 5, c + 5);
    path.lineTo(c + 5, c + 5);
    path.lineTo(c, c - 2);
    path.closePath();
    path.rect(c - 6, c - 6, 12, 2);
    ctx.strokeStyle = t['--bg-0'];
    ctx.lineWidth = 2 * 2;
    ctx.stroke(path);
    ctx.fillStyle = t['--text-2'];
    ctx.fill(path);
  }
  return ctx.getImageData(0, 0, OUTLET_CANVAS, OUTLET_CANVAS);
}

/** Chevron ">" drawn on a canvas; registered as SDF so `icon-color` can tint it. */
export function chevronImage(size = 32): ImageData | null {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = size * 0.16;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(size * 0.32, size * 0.2);
  ctx.lineTo(size * 0.68, size * 0.5);
  ctx.lineTo(size * 0.32, size * 0.8);
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}
