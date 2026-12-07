/**
 * "Where does the water of this clog end up": the clogged aryk, the zone it creates and the
 * surface path between them, computed with the engine. Shared by the jury scenario, the
 * scenario chips and the photo check, which frame the same story on the map.
 *
 * A scenario may hold several clogs. The story is told about one of them (the scenario's focus,
 * else the clog the model finds most influential) and keeps the others with their model numbers,
 * so a caption can say "and N more" without inventing anything.
 */
import type { Dataset, Scenario } from '../data/types';
import { simulate } from '../engine/graphEngine';
import type { EngineAryk, LonLat, SimInput, SimResult, Zone } from '../engine/types';

export interface StoryClog {
  aryk: EngineAryk;
  /** clog of the scenario, 0..1 */
  k: number;
  /** m³ of water on the streets that the model loses when only this clog is removed */
  reducesM3: number;
}

export interface ClogStory {
  /** the aryk the story is about: the scenario's focus, else the most influential clog */
  aryk: EngineAryk;
  /** its clog, 0..1 */
  k: number;
  /** all clogs of the scenario (k > 0): the story's aryk first, the rest by influence */
  clogs: StoryClog[];
  /** where the story's water stays: on its surface path (or the scenario's focus zone) */
  zone: Zone | null;
  /** other zones that exist only because of the clogs (none of them in the clean run) */
  otherZones: Zone[];
  /** node points from the clogged aryk's start downhill to the zone */
  path: LonLat[];
}

const pondedM3 = (r: SimResult) => r.totals.ponded_m3;

/** Ids by influence (most first), ties by id: the order does not depend on object key order. */
function byInfluence(reduces: ReadonlyMap<string, number>): string[] {
  return [...reduces.keys()].sort((a, b) => (reduces.get(b) ?? 0) - (reduces.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
}

/** Node ids of the surface path from `start` downhill, to its end (or the first loop). */
function walk(next: ReadonlyMap<string, string>, start: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined = start;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    ids.push(cursor);
    cursor = next.get(cursor);
  }
  return ids;
}

export function clogStory(dataset: Dataset, scenario: Scenario, rain = scenario.rain_mm_h, duration = scenario.duration_min): ClogStory | null {
  const { graph, params } = dataset;
  const clog = scenario.clog;
  const input = (c: Record<string, number>): SimInput => ({ rain_mm_h: rain, duration_min: duration, clog: c });
  const clean = simulate(graph, params, input({}));
  const clogged = simulate(graph, params, input(clog));

  // Influence of each clog: what the model loses on the streets without it (the others kept).
  const reduces = new Map<string, number>();
  for (const [id, k] of Object.entries(clog)) {
    if (!(k > 0) || !graph.arykById.has(id)) continue;
    const without = { ...clog };
    delete without[id];
    reduces.set(id, pondedM3(clogged) - pondedM3(simulate(graph, params, input(without))));
  }
  const ranked = byInfluence(reduces);

  const focusEdge = scenario.focus?.edge_id;
  const edgeId = focusEdge && focusEdge in clog ? focusEdge : (ranked[0] ?? Object.keys(clog).sort()[0]);
  const aryk = edgeId ? graph.arykById.get(edgeId) : undefined;
  if (!aryk) return null;

  const cleanZones = new Set(clean.zones.map((z) => z.node_id));
  const zoneById = new Map(clogged.zones.map((z) => [z.node_id, z]));
  const next = new Map(clogged.surface_links.map((l) => [l.from, l.to]));
  const focusZone = scenario.focus?.zone_node_id;
  const pathIds = walk(next, aryk.from);
  const onPath = pathIds.map((id) => zoneById.get(id)).filter((z): z is Zone => z !== undefined);
  const zone =
    (focusZone ? zoneById.get(focusZone) : undefined) ?? onPath.find((z) => !cleanZones.has(z.node_id)) ?? onPath[0] ?? null;
  // The path ends at the story's zone (a focus zone off the path: the whole way downhill).
  const stop = zone ? pathIds.indexOf(zone.node_id) : -1;
  const path = (stop >= 0 ? pathIds.slice(0, stop + 1) : pathIds).flatMap((id) => {
    const node = graph.nodeById.get(id);
    return node ? [[node.lon, node.lat] as LonLat] : [];
  });

  const clogs: StoryClog[] = [aryk.id, ...ranked.filter((id) => id !== aryk.id)].flatMap((id) => {
    const a = graph.arykById.get(id);
    return a && reduces.has(id) ? [{ aryk: a, k: clog[id] ?? 0, reducesM3: reduces.get(id) ?? 0 }] : [];
  });
  const otherZones = clogged.zones.filter((z) => !cleanZones.has(z.node_id) && z.node_id !== zone?.node_id);
  return { aryk, k: clog[aryk.id] ?? 0, clogs, zone, otherZones, path };
}

/** Everything a camera frame of the story's own aryk has to contain. */
export function storyPoints(story: ClogStory): LonLat[] {
  return [...story.aryk.coords, ...story.path, ...(story.zone ? [[story.zone.lon, story.zone.lat] as LonLat] : [])];
}

/** The whole scenario: the story plus every other clog and every other zone the clogs create. */
export function allStoryPoints(story: ClogStory): LonLat[] {
  return [
    ...storyPoints(story),
    ...story.clogs.filter((c) => c.aryk.id !== story.aryk.id).flatMap((c) => c.aryk.coords),
    ...story.otherZones.map((z) => [z.lon, z.lat] as LonLat),
  ];
}
