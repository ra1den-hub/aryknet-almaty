/**
 * Local MapLibre style (architecture §8, DESIGN.md §4): needs no network, sprites or glyphs.
 * The optional raster (CARTO Dark Matter or any XYZ set) is the only remote source and sits
 * *under* everything as an enhancement.
 */
import type {
  ExpressionSpecification,
  LayerSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString, Polygon } from 'geojson';
import type { BackgroundCollection, BBox, BuildingCollection } from '../data/types';
import type { EngineGraph } from '../engine/types';
import { LOAD_STOPS, loadStopColors, type MapTokens } from './mapTokens';

/**
 * Optional online raster under the local style. CARTO's keyless `basemaps.cartocdn.com` now
 * answers every tile with an "API KEY REQUIRED" watermark (checked 2026-12-06), so the raster is
 * opt-in at build time: VITE_BASEMAP_TILES = comma-separated XYZ URL templates,
 * VITE_BASEMAP_ATTRIBUTION = its attribution (HTML). Public values only: they end up in the bundle.
 * Without them the local schema is the whole basemap (no requests, no "offline" badge).
 */
const BASEMAP_TILES = (import.meta.env.VITE_BASEMAP_TILES ?? '')
  .split(',')
  .map((url) => url.trim())
  .filter((url) => url.startsWith('https://'));
const BASEMAP_ATTRIBUTION =
  import.meta.env.VITE_BASEMAP_ATTRIBUTION ??
  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/attributions">CARTO</a>';
export const BASEMAP_ENABLED = BASEMAP_TILES.length > 0;

/** SSR-safe `navigator.onLine === false`. */
export const browserOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;
export const BASEMAP_TIMEOUT_MS = 3000;

export const SRC = {
  carto: 'carto',
  background: 'bg',
  mask: 'mask',
  frame: 'frame',
  streets: 'graph-streets',
  /** surface links with street_id = null: straight node-to-node lines, rebuilt per result */
  directWater: 'surface-direct',
  buildings: 'buildings',
  aryks: 'graph-aryks',
} as const;

export const LAYER = {
  carto: 'carto-raster',
  buildings: 'buildings-fill',
  buildingsOutline: 'buildings-outline',
  bgMinor: 'bg-street-minor',
  bgMajor: 'bg-street-major',
  river: 'bg-river',
  mask: 'outside-mask',
  frame: 'area-frame',
  frameCorners: 'area-frame-corners',
  roadWater: 'road-water',
  roadWaterDirect: 'road-water-direct',
  glow: 'aryk-glow',
  culprit: 'aryk-culprit',
  selected: 'aryk-selected',
  osm: 'aryk-osm',
  generated: 'aryk-generated',
  chevrons: 'aryk-chevrons',
  hit: 'aryk-hit',
} as const;

export const CHEVRON_IMAGE = 'aryk-chevron';

const MAJOR_HIGHWAYS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'];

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

function arykWidth(scale = 1, extra: ExpressionSpecification | number = 0): ExpressionSpecification {
  const hoverAdd: ExpressionSpecification = ['case', isOn('hover'), 1.5, 0];
  const stops = ([12, 14, 16, 18] as const).flatMap((z) => {
    const [n, m, w] = WIDTHS[z];
    const base: ExpressionSpecification = ['match', ['get', 'width_class'], 'narrow', n, 'medium', m, w];
    return [z, ['+', ['*', base, scale], hoverAdd, extra]];
  });
  return ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as ExpressionSpecification;
}

function bboxRing([w, s, e, n]: BBox): [number, number][] {
  return [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s],
  ];
}

type Ring = [number, number][];

/** Area outline: the build's rotated `meta.frame` quadrilateral when present, else the bbox. */
export function areaRing(graph: EngineGraph, bbox: BBox): Ring {
  const frame = graph.meta.frame;
  if (Array.isArray(frame) && frame.length >= 3 && frame.every((p) => Array.isArray(p) && p.length >= 2)) {
    const ring = (frame as number[][]).map((p) => [Number(p[0]), Number(p[1])] as [number, number]);
    const first = ring[0] as [number, number];
    const last = ring[ring.length - 1] as [number, number];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
    return ring;
  }
  return bboxRing(bbox);
}

/** Signed area > 0 ⇔ counter-clockwise (lon/lat plane). */
function isCounterClockwise(ring: Ring): boolean {
  let sum = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1] as [number, number];
    const b = ring[i] as [number, number];
    sum += (b[0] - a[0]) * (b[1] + a[1]);
  }
  return sum < 0;
}

function maskCollection(ring: Ring): FeatureCollection<Polygon> {
  const world: [number, number][] = [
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
  const lerp = (a: [number, number], b: [number, number], f: number): [number, number] => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  const corners: Feature<LineString>[] = pts.map((p, i) => {
    const prev = pts[(i - 1 + pts.length) % pts.length] as [number, number];
    const next = pts[(i + 1) % pts.length] as [number, number];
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

export interface StyleOptions {
  graph: EngineGraph;
  background: BackgroundCollection;
  buildings: BuildingCollection | null;
  bbox: BBox;
  tokens: MapTokens;
  reducedMotion: boolean;
}

/** Orange road water (DESIGN.md §4.2): width and opacity grow with the normalised flow `qn` 0–1. */
function roadWaterPaint(t: MapTokens, qn: ExpressionSpecification) {
  const width = (k: number): ExpressionSpecification => ['*', k, ['+', 3, ['*', 15, qn]]];
  return {
    'line-color': t['--road'],
    'line-blur': 2,
    'line-opacity': ['case', ['>', qn, 0], 0.55, 0] as ExpressionSpecification,
    'line-width': ['interpolate', ['linear'], ['zoom'], 13, width(0.5), 15, width(1), 17, width(2)] as ExpressionSpecification,
  };
}

/** Building fill from --bg-1 (low) to --bg-2 (tall): footprints read as texture, never brighter than water. */
const BUILDING_LEVELS_TALL = 9;

export function buildStyle({ graph, background, buildings, bbox, tokens: t, reducedMotion }: StyleOptions): StyleSpecification {
  const color = loadColor(t);
  const ring = areaRing(graph, bbox);
  const layers: LayerSpecification[] = [
    { id: 'background', type: 'background', paint: { 'background-color': t['--bg-0'] } },
  ];
  if (BASEMAP_ENABLED) {
    layers.push({
      id: LAYER.carto,
      type: 'raster',
      source: SRC.carto,
      // Known offline at start: do not request a single tile (watchBasemap shows it on `online`).
      layout: { visibility: browserOffline() ? 'none' : 'visible' },
      // DESIGN.md §4.6 raster recipe: nothing on the basemap brighter than the water.
      paint: { 'raster-opacity': 0.55, 'raster-saturation': -0.6, 'raster-brightness-max': 0.7, 'raster-contrast': 0.1 },
    });
  }
  if (buildings) {
    layers.push(
      {
        id: LAYER.buildings,
        type: 'fill',
        source: SRC.buildings,
        paint: {
          'fill-color': ['interpolate', ['linear'], ['coalesce', ['get', 'levels'], 1], 1, t['--bg-1'], BUILDING_LEVELS_TALL, t['--bg-2']],
          'fill-opacity': 0.9,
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
    { id: LAYER.mask, type: 'fill', source: SRC.mask, paint: { 'fill-color': t['--map-outside'], 'fill-opacity': 0.7 } },
    {
      id: LAYER.river,
      type: 'line',
      source: SRC.background,
      filter: ['==', ['get', 'kind'], 'river'],
      paint: { 'line-color': t['--water-idle'], 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 13, 2, 17, 8] },
    },
    {
      id: LAYER.bgMinor,
      type: 'line',
      source: SRC.background,
      filter: ['all', ['!=', ['get', 'kind'], 'river'], ['!', isMajor]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t['--map-street-minor'], 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 1, 17, 3] },
    },
    {
      id: LAYER.bgMajor,
      type: 'line',
      source: SRC.background,
      filter: ['all', ['!=', ['get', 'kind'], 'river'], isMajor],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t['--map-street-major'], 'line-width': ['interpolate', ['linear'], ['zoom'], 14, 1.5, 17, 5] },
    },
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
    {
      id: LAYER.roadWater,
      type: 'line',
      source: SRC.streets,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: roadWaterPaint(t, ['coalesce', ['feature-state', 'qn'], 0]),
    },
    {
      id: LAYER.roadWaterDirect,
      type: 'line',
      source: SRC.directWater,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: roadWaterPaint(t, ['coalesce', ['get', 'qn'], 0]),
    },
    {
      id: LAYER.glow,
      type: 'line',
      source: SRC.aryks,
      filter: ['==', ['get', 'source'], 'osm'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': color,
        'line-width': arykWidth(3),
        'line-blur': 4,
        'line-opacity': ['case', ['>=', loadExpr, 1], 0.5, 0.25],
      },
    },
    {
      id: LAYER.culprit,
      type: 'line',
      source: SRC.aryks,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': t['--road'],
        'line-width': arykWidth(1, 8),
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
        'line-width': arykWidth(1, 6),
        'line-opacity': ['case', isOn('selected'), 0.9, 0],
      },
    },
    {
      id: LAYER.osm,
      type: 'line',
      source: SRC.aryks,
      filter: ['==', ['get', 'source'], 'osm'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': arykWidth() },
    },
    {
      id: LAYER.generated,
      type: 'line',
      source: SRC.aryks,
      filter: ['!=', ['get', 'source'], 'osm'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': arykWidth(), 'line-opacity': 0.8, 'line-dasharray': [2, 1.5] },
    },
    {
      id: LAYER.chevrons,
      type: 'symbol',
      source: SRC.aryks,
      minzoom: 13,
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
      paint: { 'line-color': t['--bg-0'], 'line-opacity': 0, 'line-width': 14 },
    },
  );

  return {
    version: 8,
    name: 'ArykNet local',
    sources: {
      ...(BASEMAP_ENABLED
        ? {
            [SRC.carto]: {
              type: 'raster',
              tiles: BASEMAP_TILES,
              tileSize: 256,
              maxzoom: 20,
              attribution: BASEMAP_ATTRIBUTION,
            },
          }
        : {}),
      [SRC.background]: { type: 'geojson', data: background },
      [SRC.mask]: { type: 'geojson', data: maskCollection(ring) },
      [SRC.frame]: { type: 'geojson', data: frameCollection(ring) },
      [SRC.streets]: { type: 'geojson', data: graphStreets(graph), promoteId: 'id' },
      [SRC.directWater]: { type: 'geojson', data: EMPTY_LINES },
      ...(buildings ? { [SRC.buildings]: { type: 'geojson' as const, data: buildings } } : {}),
      [SRC.aryks]: { type: 'geojson', data: graphAryks(graph), promoteId: 'id' },
    },
    layers,
  };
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

/** Background street colours: dimmed when the raster basemap is visible (architecture §8). */
export const BG_STREET_OPACITY = { online: 0.35, offline: 1 } as const;
