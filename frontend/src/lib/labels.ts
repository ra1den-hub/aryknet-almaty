/** Localised names from the data (label_kk / name_kk / street_kk); the engine keeps the Russian ones. */
import type { EngineGraph } from '../engine/types';
import type { Lang } from '../i18n/i18n';

export function nodeLabel(graph: EngineGraph, id: string, lang: Lang): string {
  const n = graph.nodeById.get(id);
  if (!n) return id;
  return lang === 'kk' && n.label_kk ? n.label_kk : n.label;
}

export function arykStreet(graph: EngineGraph, id: string, lang: Lang): string {
  const a = graph.arykById.get(id);
  if (!a) return id;
  return lang === 'kk' && a.street_kk ? a.street_kk : a.street;
}

/** Russian river name → Kazakh one, from the river lines of `streets.geojson` (`name_kk ?? name`). */
export function riverNamesKk(features: readonly { properties: { kind?: string; name?: string; name_kk?: string | null } | null }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of features) {
    const p = f.properties;
    if (p?.kind === 'river' && p.name && p.name_kk) out.set(p.name, p.name_kk);
  }
  return out;
}

const LABEL_SEP = ' × ';

/**
 * Label of an outlet node. The graph's `label_kk` of a river outlet ends with the Russian river name
 * ("Абай × Большая Алматинка өзені"); in kk the river part is rebuilt from the river's own `name_kk`.
 */
export function outletLabel(graph: EngineGraph, id: string, lang: Lang, riversKk: ReadonlyMap<string, string>, riverLabel: (name: string) => string): string {
  const n = graph.nodeById.get(id);
  const base = nodeLabel(graph, id, lang);
  if (!n || lang !== 'kk' || n.outlet_kind !== 'river' || !n.river || !n.label_kk) return base;
  const streets = n.label_kk.split(LABEL_SEP).slice(0, -1);
  return [...streets, riverLabel(riversKk.get(n.river) ?? n.river)].join(LABEL_SEP);
}
