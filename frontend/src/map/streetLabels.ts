import type { EngineGraph, LonLat } from '../engine/types';
import { midpoint, textAngle } from '../lib/geo';

export interface StreetLabel {
  name: string;
  at: LonLat;
  angle: number;
}

const RANK: Record<string, number> = { primary: 4, secondary: 3, tertiary: 2, residential: 1 };
const MAX_LABELS = 10;

/**
 * DESIGN.md §4.6: HTML labels for the boundary streets and the main inner ones only.
 * Ranking: highway class, then total length inside the frame. Placed on the longest segment.
 */
export function pickStreetLabels(graph: EngineGraph): StreetLabel[] {
  const byName = new Map<string, { rank: number; total: number; best: { len: number; coords: LonLat[] } }>();
  for (const s of graph.streets) {
    if (!s.name) continue;
    const entry = byName.get(s.name) ?? { rank: 0, total: 0, best: { len: -1, coords: s.coords } };
    entry.rank = Math.max(entry.rank, RANK[s.highway] ?? 0);
    entry.total += s.length_m;
    if (s.length_m > entry.best.len) entry.best = { len: s.length_m, coords: s.coords };
    byName.set(s.name, entry);
  }
  return [...byName.entries()]
    .sort(([na, a], [nb, b]) => b.rank - a.rank || b.total - a.total || (na < nb ? -1 : 1))
    .slice(0, MAX_LABELS)
    .map(([name, { best }]) => {
      const first = best.coords[0] as LonLat;
      const last = best.coords[best.coords.length - 1] as LonLat;
      return { name, at: midpoint(best.coords), angle: textAngle(first, last) };
    });
}
