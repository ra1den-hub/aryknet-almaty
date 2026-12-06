/**
 * "Where does the water of this clog end up": the clogged aryk, the zone it creates and the
 * surface path between them, computed with the engine. Shared by the jury scenario and the
 * scenario chips, which frame the same story on the map.
 */
import type { Dataset, Scenario } from '../data/types';
import { run } from '../engine/graphEngine';
import type { EngineAryk, LonLat, Zone } from '../engine/types';

export interface ClogStory {
  aryk: EngineAryk;
  zone: Zone | null;
  /** node points from the clogged aryk's start downhill to the zone */
  path: LonLat[];
}

export function clogStory(dataset: Dataset, scenario: Scenario, rain = scenario.rain_mm_h, duration = scenario.duration_min): ClogStory | null {
  const { graph, params } = dataset;
  const clog = scenario.clog;
  const focusEdge = scenario.focus?.edge_id;
  const edgeId = focusEdge && focusEdge in clog ? focusEdge : Object.keys(clog).sort()[0];
  const aryk = edgeId ? graph.arykById.get(edgeId) : undefined;
  if (!aryk) return null;
  const clean = run(graph, params, { rain_mm_h: rain, duration_min: duration, clog: {} });
  const clogged = run(graph, params, { rain_mm_h: rain, duration_min: duration, clog });
  const cleanZones = new Set(clean.zones.map((z) => z.node_id));
  const focusZone = scenario.focus?.zone_node_id;
  const zone =
    clogged.zones.find((x) => x.node_id === focusZone) ?? clogged.zones.find((x) => !cleanZones.has(x.node_id)) ?? clogged.zones[0] ?? null;

  const next = new Map(clogged.surface_links.map((l) => [l.from, l.to]));
  const path: LonLat[] = [];
  let cursor: string | undefined = aryk.from;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const node = graph.nodeById.get(cursor);
    if (node) path.push([node.lon, node.lat]);
    if (zone && cursor === zone.node_id) break;
    cursor = next.get(cursor);
  }
  return { aryk, zone, path };
}

/** Everything a camera frame of the story has to contain. */
export function storyPoints(story: ClogStory): LonLat[] {
  return [...story.aryk.coords, ...story.path, ...(story.zone ? [[story.zone.lon, story.zone.lat] as LonLat] : [])];
}
