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
