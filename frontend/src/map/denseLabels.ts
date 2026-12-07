/**
 * Street and river labels of a dense area (DESIGN.md §10.5). The pilot keeps `streetLabels.ts`.
 *
 * - below z14: boundary streets → assumed-drain streets → other primary, at most 10 with the rivers;
 * - z14–16: primary → secondary → tertiary, longer first, one label per street in view, at most 40;
 * - z16+: residential too;
 * - rivers: one label per river in view at any zoom;
 * - labels keep 120 px apart and give way to markers (zone chips, clogs, recommendations, neighbour).
 *
 * Pure: the screen projection is passed in, so it is tested without MapLibre.
 */
import type { AreaTraits, BackgroundCollection } from '../data/types';
import type { EngineGraph, LonLat } from '../engine/types';
import type { Lang } from '../i18n/i18n';
import { lineLengthM, midpoint, polylineDistanceM, textAngle } from '../lib/geo';

export interface PlacedLabel {
  key: string;
  kind: 'street' | 'river';
  name: string;
  at: LonLat;
  angle: number;
}

interface Segment {
  at: LonLat;
  angle: number;
  length: number;
}

interface Candidate {
  ru: string;
  kk: string;
  rank: number;
  total: number;
  segments: Segment[];
}

export interface DenseLabelIndex {
  /** below z14, in priority order */
  overview: Candidate[];
  /** z14+, in priority order */
  detail: Candidate[];
  rivers: Candidate[];
}

const RANK = { primary: 4, secondary: 3, tertiary: 2, residential: 1 } as const;
const rankOf = (highway: string): number => (RANK as Record<string, number>)[highway] ?? 0;
const DETAIL_MIN_RANK = { below16: RANK.tertiary, from16: RANK.residential } as const;
const LIMIT = { overview: 10, detail: 40 } as const;
export const LABEL_SPACING_PX = 120;
/** Clearance from a marker (chip, clog, recommendation, neighbour label), px. */
const MARKER_CLEARANCE_PX = 56;
/** A street runs along the area edge when this much of it lies within EDGE_M of the outline. */
const EDGE_M = 80;
const EDGE_MIN_LENGTH_M = 500;
export const DETAIL_ZOOM = 14;
const RESIDENTIAL_ZOOM = 16;

function segmentOf(coords: readonly LonLat[], length: number): Segment {
  return { at: midpoint(coords), angle: textAngle(coords[0] as LonLat, coords[coords.length - 1] as LonLat), length };
}

const byPriority = (a: Candidate, b: Candidate) => b.rank - a.rank || b.total - a.total || (a.ru < b.ru ? -1 : 1);

export function buildDenseLabelIndex(graph: EngineGraph, background: BackgroundCollection, ring: readonly LonLat[], traits: Pick<AreaTraits, 'assumedStreets'>): DenseLabelIndex {
  const streets = new Map<string, Candidate>();
  const edgeLength = new Map<string, number>();
  for (const s of graph.streets) {
    if (!s.name) continue;
    const c = streets.get(s.name) ?? { ru: s.name, kk: s.name, rank: 0, total: 0, segments: [] };
    c.rank = Math.max(c.rank, rankOf(s.highway));
    c.total += s.length_m;
    if (s.name_kk) c.kk = s.name_kk;
    c.segments.push(segmentOf(s.coords, s.length_m));
    streets.set(s.name, c);
    if (polylineDistanceM(ring, midpoint(s.coords)) <= EDGE_M) edgeLength.set(s.name, (edgeLength.get(s.name) ?? 0) + s.length_m);
  }

  const edge = [...edgeLength.entries()]
    .filter(([, len]) => len >= EDGE_MIN_LENGTH_M)
    .sort(([a, la], [b, lb]) => lb - la || (a < b ? -1 : 1))
    .map(([name]) => name);
  const assumed = traits.assumedStreets.map((s) => s.ru);
  const primary = [...streets.values()].filter((c) => c.rank === RANK.primary).sort(byPriority).map((c) => c.ru);
  const overviewNames = [...new Set([...edge, ...assumed, ...primary])];

  const rivers = new Map<string, Candidate>();
  for (const f of background.features) {
    const name = f.properties?.name;
    if (f.properties?.kind !== 'river' || !name || f.geometry.type !== 'LineString') continue;
    const coords = f.geometry.coordinates as LonLat[];
    if (coords.length < 2) continue;
    const c = rivers.get(name) ?? { ru: name, kk: name, rank: 0, total: 0, segments: [] };
    const kk = f.properties?.name_kk;
    if (kk) c.kk = kk;
    const length = lineLengthM(coords);
    c.total += length;
    c.segments.push(segmentOf(coords, length));
    rivers.set(name, c);
  }

  return {
    overview: overviewNames.map((n) => streets.get(n)).filter((c): c is Candidate => c !== undefined),
    detail: [...streets.values()].filter((c) => c.rank >= RANK.residential).sort(byPriority),
    rivers: [...rivers.values()].sort((a, b) => b.total - a.total),
  };
}

export interface LabelView {
  zoom: number;
  inView: (at: LonLat) => boolean;
  project: (at: LonLat) => { x: number; y: number };
}

interface Point {
  x: number;
  y: number;
}

const far = (p: Point, others: readonly Point[], min: number) => others.every((o) => Math.hypot(o.x - p.x, o.y - p.y) >= min);

/** The longest segment of a candidate inside the view, or null. */
function bestInView(c: Candidate, view: LabelView): Segment | null {
  let best: Segment | null = null;
  for (const s of c.segments) if (view.inView(s.at) && (!best || s.length > best.length)) best = s;
  return best;
}

/**
 * Labels for the current view. `markers` are screen points of markers that win over labels;
 * `riverName` formats a river label ("р. Есентай").
 */
export function pickDenseLabels(
  index: DenseLabelIndex,
  view: LabelView,
  markers: readonly Point[],
  lang: Lang,
  riverName: (name: string) => string,
): PlacedLabel[] {
  const placed: Point[] = [];
  const out: PlacedLabel[] = [];
  const tryPlace = (c: Candidate, kind: PlacedLabel['kind']): void => {
    const seg = bestInView(c, view);
    if (!seg) return;
    const p = view.project(seg.at);
    if (!far(p, placed, LABEL_SPACING_PX) || !far(p, markers, MARKER_CLEARANCE_PX)) return;
    placed.push(p);
    const name = lang === 'kk' ? c.kk : c.ru;
    out.push({ key: `${kind}:${c.ru}`, kind, name: kind === 'river' ? riverName(name) : name, at: seg.at, angle: seg.angle });
  };

  const detail = view.zoom >= DETAIL_ZOOM;
  // rivers first: they are drawn at any zoom, one per river
  for (const river of index.rivers) tryPlace(river, 'river');
  const rivers = out.length;
  if (!detail) {
    for (const c of index.overview) {
      if (out.length >= LIMIT.overview) break;
      tryPlace(c, 'street');
    }
    return out;
  }
  const minRank = view.zoom >= RESIDENTIAL_ZOOM ? DETAIL_MIN_RANK.from16 : DETAIL_MIN_RANK.below16;
  for (const c of index.detail) {
    if (out.length - rivers >= LIMIT.detail) break;
    if (c.rank >= minRank) tryPlace(c, 'street');
  }
  return out;
}
