/**
 * Whole percentages that add up to exactly 100 (largest remainder method, DESIGN.md §10.3).
 * All zeros (no runoff) stay zeros.
 */
export function wholePercents(values: readonly number[]): number[] {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => 0);
  const exact = values.map((v) => (Math.max(0, v) / total) * 100);
  const floors = exact.map(Math.floor);
  let left = 100 - floors.reduce((s, v) => s + v, 0);
  const order = exact.map((e, i) => ({ i, rest: e - Math.floor(e) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    left -= 1;
  }
  return floors;
}

/** Below this share a non-zero part reads "< 1 %" instead of a rounded 0 or 1. */
export const TINY_SHARE = 0.005;
