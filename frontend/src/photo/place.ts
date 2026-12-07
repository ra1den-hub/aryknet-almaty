/**
 * Where a photo belongs on the map and what applying it to the model does.
 *
 * - `area`: next to an aryk of the open area: its clog can be set here;
 * - `other`: inside another built area: open that area, then apply (architecture §18.7);
 * - `city`: outside every area: a resident's signal on the map, no simulation (§16);
 * - `none`: no point was given.
 */
import { AREA_IDS } from '../data/areas';
import type { AreaOutline, Dataset } from '../data/types';
import type { EngineGraph, LonLat } from '../engine/types';
import type { MessageKey } from '../i18n/i18n';
import { polylineDistanceM, segmentDistanceM } from '../lib/geo';
import { clogStory, storyPoints } from '../state/clogStory';
import type { SimSnapshot } from '../state/simState';
import type { PhotoLocation } from './contract';

/**
 * Farthest a point may be from an aryk and still be "this aryk": the backend's ATTACH_MAX_M
 * (backend/app/photo_rules.py). Used for the manual estimate, when the backend did not locate it.
 */
export const SNAP_MAX_M = 40;
/** The backend's tolerance at an area edge: the axis of a shared street is in both areas. */
export const AREA_EDGE_M = 10;

export type PhotoPlace =
  | { kind: 'none' }
  | { kind: 'city'; at: LonLat }
  | { kind: 'area'; at: LonLat; edgeId: string; distanceM: number | null }
  | { kind: 'other'; at: LonLat; area: string; edgeId: string | null; distanceM: number | null };

/** What placement needs to know: the open area and the outlines of the other built areas. */
export interface PlaceContext {
  area: string;
  graph: EngineGraph;
  outline: AreaOutline;
  /** Other built areas, registry order (the tie-break order of the backend). */
  others: ReadonlyMap<string, AreaOutline>;
}

export function nearestAryk(graph: EngineGraph, at: LonLat): { edgeId: string; distanceM: number } | null {
  let best: { edgeId: string; distanceM: number } | null = null;
  for (const aryk of graph.aryks) {
    for (let i = 1; i < aryk.coords.length; i++) {
      const d = segmentDistanceM(at, aryk.coords[i - 1] as LonLat, aryk.coords[i] as LonLat);
      if (!best || d < best.distanceM) best = { edgeId: aryk.id, distanceM: d };
    }
  }
  return best;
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

/** Inside the area outline, or within AREA_EDGE_M of it (as the backend decides). */
export function insideArea(outline: AreaOutline, at: LonLat): boolean {
  return insidePolygon(outline.ring, at) || polylineDistanceM(outline.ring, at) <= AREA_EDGE_M;
}

/** The aryk of the open area a point snaps to, within `maxM`. */
export function snapToAryk(graph: EngineGraph, at: LonLat, maxM = SNAP_MAX_M): { edgeId: string; distanceM: number } | null {
  const near = nearestAryk(graph, at);
  return near && near.distanceM <= maxM ? near : null;
}

/** Client-side placement (manual estimate, or a point moved after the AI answered). */
export function locatePlace(ctx: PlaceContext, at: LonLat | null, maxM = SNAP_MAX_M): PhotoPlace {
  if (!at) return { kind: 'none' };
  if (insideArea(ctx.outline, at)) {
    const near = snapToAryk(ctx.graph, at, maxM);
    if (near) return { kind: 'area', at, edgeId: near.edgeId, distanceM: near.distanceM };
  }
  for (const [area, outline] of ctx.others) {
    if (insideArea(outline, at)) return { kind: 'other', at, area, edgeId: null, distanceM: null };
  }
  return { kind: 'city', at };
}

/**
 * Placement from the AI answer. The backend's `location` wins; if it is missing, or names an
 * aryk this build's graph does not have, the point is placed on the client.
 */
export function placeFromAnalysis(ctx: PlaceContext, location: PhotoLocation | null, at: LonLat | null): PhotoPlace {
  if (!at) return { kind: 'none' };
  if (!location) return locatePlace(ctx, at);
  if (!location.in_area || location.area === null) return { kind: 'city', at };
  if (location.area === ctx.area) {
    if (location.edge_id && ctx.graph.arykById.has(location.edge_id)) {
      return { kind: 'area', at, edgeId: location.edge_id, distanceM: location.distance_m };
    }
    return locatePlace(ctx, at);
  }
  if (AREA_IDS.includes(location.area)) {
    return { kind: 'other', at, area: location.area, edgeId: location.edge_id, distanceM: location.distance_m };
  }
  // an area this build does not have: the point is still placed by what the client knows
  return locatePlace(ctx, at);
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
