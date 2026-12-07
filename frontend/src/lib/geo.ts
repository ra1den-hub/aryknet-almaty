import type { LonLat } from '../engine/types';
import type { BBox } from '../data/types';

const M_PER_DEG_LAT = 111_320;
const toRad = (deg: number) => (deg * Math.PI) / 180;

function meters(a: LonLat, b: LonLat): number {
  const kx = M_PER_DEG_LAT * Math.cos(toRad((a[1] + b[1]) / 2));
  return Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * M_PER_DEG_LAT);
}

/** Point halfway along a polyline (by length). */
export function midpoint(coords: readonly LonLat[]): LonLat {
  if (coords.length === 0) return [0, 0];
  if (coords.length === 1) return coords[0] as LonLat;
  const lengths = coords.slice(1).map((c, i) => meters(coords[i] as LonLat, c));
  let rest = lengths.reduce((s, l) => s + l, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i] ?? 0;
    if (rest <= l || i === lengths.length - 1) {
      const a = coords[i] as LonLat;
      const b = coords[i + 1] as LonLat;
      const f = l > 0 ? Math.min(1, rest / l) : 0;
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    }
    rest -= l;
  }
  return coords[coords.length - 1] as LonLat;
}

/** Readable text angle (deg, −90…90) of a segment on a north-up map; positive = clockwise. */
export function textAngle(a: LonLat, b: LonLat): number {
  const dx = (b[0] - a[0]) * Math.cos(toRad((a[1] + b[1]) / 2));
  const dy = b[1] - a[1];
  let deg = (-Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  if (deg < -90) deg += 180;
  return deg;
}

/** Bounding box grown by `m` metres on each side. */
export function growBBox([w, s, e, n]: BBox, m: number): BBox {
  const dLat = m / M_PER_DEG_LAT;
  const dLon = m / (M_PER_DEG_LAT * Math.cos(toRad((s + n) / 2)));
  return [w - dLon, s - dLat, e + dLon, n + dLat];
}

/** Distance in metres from `p` to the segment a–b (local equirectangular projection around `p`). */
export function segmentDistanceM(p: LonLat, a: LonLat, b: LonLat): number {
  const kx = M_PER_DEG_LAT * Math.cos(toRad(p[1]));
  const ax = (a[0] - p[0]) * kx;
  const ay = (a[1] - p[1]) * M_PER_DEG_LAT;
  const dx = (b[0] - p[0]) * kx - ax;
  const dy = (b[1] - p[1]) * M_PER_DEG_LAT - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/** Distance in metres from `p` to a polyline or closed ring. */
export function polylineDistanceM(line: readonly LonLat[], p: LonLat): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) best = Math.min(best, segmentDistanceM(p, line[i - 1] as LonLat, line[i] as LonLat));
  return best;
}

/** Length of a polyline, m. */
export function lineLengthM(coords: readonly LonLat[]): number {
  let sum = 0;
  for (let i = 1; i < coords.length; i++) sum += meters(coords[i - 1] as LonLat, coords[i] as LonLat);
  return sum;
}
