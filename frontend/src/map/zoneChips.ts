/**
 * Zone markers at a given zoom: circle size and which volume chips are drawn.
 * Pure (screen points in, decisions out) so it can be tested without MapLibre.
 */

const D_MIN = 28;
const D_MAX = 128;
/** At this zoom and closer the circle has its full size; zooming out shrinks it. */
const FULL_SIZE_ZOOM = 16;
/** Smallest share of the full size, so far away a zone still reads as a zone. */
const MIN_SCALE = 0.35;
/** Smallest circle on screen, px. */
const D_FLOOR = 16;

/** Circle diameter in px for a volume (m³) at a zoom: area grows with volume, shrinks when zoomed out. */
export function zoneDiameter(volumeM3: number, zoom: number): number {
  const full = Math.min(D_MAX, Math.max(D_MIN, D_MIN + 4.4 * Math.sqrt(Math.max(0, volumeM3))));
  const scale = Math.min(1, Math.max(MIN_SCALE, 2 ** (zoom - FULL_SIZE_ZOOM)));
  return Math.max(D_FLOOR, full * scale);
}

export interface ChipInput {
  id: string;
  /** projected marker anchor, px */
  x: number;
  y: number;
  /** circle diameter, px */
  d: number;
  volume: number;
  /** chip text, used to estimate its width */
  text: string;
}

export interface ChipDecision {
  shown: boolean;
  /** neighbours whose chips are folded into this one ("+N") */
  extra: number;
}

const CHIP_H = 22;
const CHIP_GAP = 4;
/** icon + gaps + padding + border, px */
const CHIP_CHROME = 32;
/** average glyph width of the micro size, px */
const CHIP_CHAR = 7;
const CHIP_MARGIN = 4;

interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}

function chipBox(c: ChipInput): Box {
  const w = CHIP_CHROME + CHIP_CHAR * c.text.length;
  const bottom = c.y - c.d / 2 - CHIP_GAP;
  return { l: c.x - w / 2 - CHIP_MARGIN, r: c.x + w / 2 + CHIP_MARGIN, t: bottom - CHIP_H - CHIP_MARGIN, b: bottom + CHIP_MARGIN };
}

const overlaps = (a: Box, b: Box) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

/**
 * Greedy declutter: the biggest zones keep their chips; a chip that would cover one already
 * placed is folded into it as "+N". Ties break by id, so the result is stable.
 */
export function declutterChips(items: readonly ChipInput[]): Map<string, ChipDecision> {
  const order = [...items].sort((a, b) => b.volume - a.volume || (a.id < b.id ? -1 : 1));
  const placed: { id: string; box: Box }[] = [];
  const result = new Map<string, ChipDecision>();
  for (const item of order) {
    const box = chipBox(item);
    const hit = placed.find((p) => overlaps(p.box, box));
    if (hit) {
      result.set(item.id, { shown: false, extra: 0 });
      const leader = result.get(hit.id);
      if (leader) leader.extra += 1;
    } else {
      placed.push({ id: item.id, box });
      result.set(item.id, { shown: true, extra: 0 });
    }
  }
  return result;
}

/**
 * DESIGN.md §10.5, dense area: the zones that get a DOM marker (circle + chip) — the `limit`
 * biggest of those in view. The rest are drawn by a GL circle layer; all stay in the list.
 */
export function pickDomZones<Z extends { node_id: string; volume_m3: number }>(zones: readonly Z[], inView: (z: Z) => boolean, limit: number): Z[] {
  return zones
    .filter(inView)
    .sort((a, b) => b.volume_m3 - a.volume_m3 || (a.node_id < b.node_id ? -1 : 1))
    .slice(0, limit);
}
