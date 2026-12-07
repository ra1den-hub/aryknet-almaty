/**
 * Where a photo belongs on the map and what applying it to the model does.
 *
 * - `pilot`: the point is in the modelled area next to an aryk of the graph: its clog can be set.
 * - `city`: anywhere else in the city: a resident's signal on the map, no simulation
 *   (architecture §16).
 * - `none`: no point was given.
 */
import type { BBox, Dataset } from '../data/types';
import type { EngineGraph, LonLat } from '../engine/types';
import type { MessageKey } from '../i18n/i18n';
import { clogStory, storyPoints } from '../state/clogStory';
import type { SimSnapshot } from '../state/simState';
import type { PhotoLocation } from './contract';

/**
 * Farthest a point may be from an aryk and still be "this aryk": the backend's ATTACH_MAX_M
 * (backend/app/photo_rules.py). Used for the manual estimate, when the backend did not locate it.
 */
export const SNAP_MAX_M = 40;

export type PhotoPlace =
  | { kind: 'none' }
  | { kind: 'city'; at: LonLat }
  | { kind: 'pilot'; at: LonLat; edgeId: string; distanceM: number | null };

const M_PER_DEG_LAT = 111_320;

/** Distance in metres from `p` to the segment a–b (local equirectangular projection). */
function toSegmentM(p: LonLat, a: LonLat, b: LonLat): number {
  const kx = M_PER_DEG_LAT * Math.cos((p[1] * Math.PI) / 180);
  const ax = (a[0] - p[0]) * kx;
  const ay = (a[1] - p[1]) * M_PER_DEG_LAT;
  const bx = (b[0] - p[0]) * kx;
  const by = (b[1] - p[1]) * M_PER_DEG_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

export function nearestAryk(graph: EngineGraph, at: LonLat): { edgeId: string; distanceM: number } | null {
  let best: { edgeId: string; distanceM: number } | null = null;
  for (const aryk of graph.aryks) {
    for (let i = 1; i < aryk.coords.length; i++) {
      const d = toSegmentM(at, aryk.coords[i - 1] as LonLat, aryk.coords[i] as LonLat);
      if (!best || d < best.distanceM) best = { edgeId: aryk.id, distanceM: d };
    }
  }
  return best;
}

export function insideBBox([w, s, e, n]: BBox, [lon, lat]: LonLat): boolean {
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

/** Ray casting; the ring may be open or closed. */
export function insidePolygon(ring: readonly LonLat[], [x, y]: LonLat): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as LonLat;
    const [xj, yj] = ring[j] as LonLat;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const isRing = (v: unknown): v is LonLat[] =>
  Array.isArray(v) && v.length >= 3 && v.every((p) => Array.isArray(p) && p.length >= 2 && p.every((c) => typeof c === 'number'));

/** The modelled area: the graph's `meta.frame` (what the backend uses), else its bbox. */
export function insidePilot(graph: EngineGraph, bbox: BBox, at: LonLat): boolean {
  const frame = graph.meta.frame;
  return isRing(frame) ? insidePolygon(frame, at) : insideBBox(bbox, at);
}

/** Client-side placement (manual estimate, or a point moved after the AI answered). */
export function locatePlace(graph: EngineGraph, bbox: BBox, at: LonLat | null, maxM = SNAP_MAX_M): PhotoPlace {
  if (!at) return { kind: 'none' };
  if (!insidePilot(graph, bbox, at)) return { kind: 'city', at };
  const near = nearestAryk(graph, at);
  return near && near.distanceM <= maxM ? { kind: 'pilot', at, edgeId: near.edgeId, distanceM: near.distanceM } : { kind: 'city', at };
}

/**
 * Placement from the AI answer. The backend's `location` wins; if it is missing, or names an
 * aryk this build's graph does not have, the point is placed on the client.
 */
export function placeFromAnalysis(graph: EngineGraph, bbox: BBox, location: PhotoLocation | null, at: LonLat | null): PhotoPlace {
  if (!at) return { kind: 'none' };
  if (location && !location.in_pilot) return { kind: 'city', at };
  if (location?.edge_id && graph.arykById.has(location.edge_id)) {
    return { kind: 'pilot', at, edgeId: location.edge_id, distanceM: location.distance_m };
  }
  return locatePlace(graph, bbox, at);
}

/**
 * Points to frame after a photo's clog is applied: the clogged aryk, the surface path of its
 * water and the zone it floods (the same "clog → zone" frame as the scenario chips), plus the
 * photo itself.
 */
export function photoFrame(dataset: Dataset, sim: Pick<SimSnapshot, 'rain' | 'duration' | 'clog'>, edgeId: string, k: number, at: LonLat): LonLat[] {
  const story = clogStory(dataset, {
    id: 'photo',
    title_key: 'photo.title',
    rain_mm_h: sim.rain,
    duration_min: sim.duration,
    clog: { ...sim.clog, [edgeId]: k },
    focus: { edge_id: edgeId },
  });
  const aryk = dataset.graph.arykById.get(edgeId);
  const points = story ? storyPoints(story) : (aryk?.coords ?? []);
  return [...points, at];
}

/**
 * Text after "apply": what the model says now, from the zones of the current run (null while it
 * is being recalculated), never a guess.
 */
export function appliedKey(floodZones: number | null): MessageKey {
  if (floodZones === null) return 'photo.applied.base';
  return floodZones === 0 ? 'photo.applied.calm' : 'photo.applied';
}
