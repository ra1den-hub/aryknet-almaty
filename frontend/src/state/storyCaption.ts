/**
 * Captions of the jury scenario that describe the clogs (steps 2, 3, 4 and 6). Every number
 * comes from the scenario or from the model run (`clogStory`), never from the text itself.
 * One clog: the original wording. Several: the story's clog, how many there are, and the other
 * zones the clogs create.
 */
import type { EngineGraph, ZoneKind } from '../engine/types';
import type { Lang, MessageKey } from '../i18n/i18n';
import { fmtNum, fmtPct, withUnit } from '../lib/format';
import { arykStreet, nodeLabel } from '../lib/labels';
import type { ClogStory } from './clogStory';

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

export interface StoryFacts {
  /** street of the story's aryk, in the interface language */
  street: string;
  /** clogs of the scenario (k > 0), the story's one included */
  clogCount: number;
  /** smallest and largest clog among them, 0..1 */
  kMin: number;
  kMax: number;
  zone: { label: string; kind: ZoneKind; volume: number } | null;
  /** zones created by the clogs besides the story's zone, and their water */
  otherZones: { count: number; volume: number };
}

export function storyFacts(graph: EngineGraph, story: ClogStory, lang: Lang): StoryFacts {
  const ks = story.clogs.length > 0 ? story.clogs.map((c) => c.k) : [story.k];
  const z = story.zone;
  return {
    street: arykStreet(graph, story.aryk.id, lang),
    clogCount: Math.max(1, story.clogs.length),
    kMin: Math.min(...ks),
    kMax: Math.max(...ks),
    zone: z ? { label: nodeLabel(graph, z.node_id, lang), kind: z.kind, volume: z.volume_m3 } : null,
    otherZones: { count: story.otherZones.length, volume: story.otherZones.reduce((s, x) => s + x.volume_m3, 0) },
  };
}

const several = (f: StoryFacts) => f.clogCount > 1;

/** Step 2: the clogged aryk (and how many clogged ones there are). */
export function arykCaption(t: Translate, f: StoryFacts): string {
  return several(f) ? t('jury.s2.multi', { street: f.street, count: f.clogCount }) : t('jury.s2', { street: f.street });
}

/** Step 3: how much it is clogged ("90 %", or "50–90 %" when the clogs differ). */
export function clogCaption(t: Translate, f: StoryFacts): string {
  const lo = fmtPct(f.kMin);
  const hi = fmtPct(f.kMax);
  const pct = withUnit(lo === hi ? hi : `${lo}–${hi}`, t('unit.pct'));
  return t(several(f) ? 'jury.s3.multi' : 'jury.s3', { pct });
}

/** Step 4: the aryk (or aryks) overflow. */
export function overflowCaption(t: Translate, f: StoryFacts): string {
  return t(several(f) ? 'jury.s4.multi' : 'jury.s4');
}

/** Step 6: where the story's water stays, plus the other zones the clogs create. */
export function zoneCaption(t: Translate, f: StoryFacts): string {
  const main = f.zone
    ? t(f.zone.kind === 'outlet' ? 'jury.s6.outlet' : 'jury.s6', { volume: fmtNum(f.zone.volume), label: f.zone.label })
    : t('jury.s6.none');
  if (f.otherZones.count === 0) return main;
  const others = t(f.zone ? 'jury.s6.more' : 'jury.s6.zones', { count: f.otherZones.count, volume: fmtNum(f.otherZones.volume) });
  return `${main}. ${others}`;
}
