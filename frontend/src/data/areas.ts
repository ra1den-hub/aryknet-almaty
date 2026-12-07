/**
 * Model areas of this build (architecture §18.3, §18.5): the registry order of `data/areas.json`
 * filtered to areas that have a graph. Lives in the entry chunk (the URL decides what to preload).
 */
import areasJson from '@data/areas.json';
import { AREAS_WITH_GRAPH } from './sources';

interface RegistryEntry {
  title_ru?: string;
  title_kk?: string;
}

interface Registry {
  default?: string;
  areas?: Record<string, RegistryEntry>;
}

const registry = areasJson as Registry;
const entries = registry.areas ?? {};

/** Built areas in registry order: the order of the switcher and the photo tie-break (pilot first). */
export const AREA_IDS: readonly string[] = Object.keys(entries).filter((id) => AREAS_WITH_GRAPH.has(id));

/** `/map` without `?area=`. Not necessarily built: then opening it is an error, not the mock. */
export const DEFAULT_AREA: string = registry.default ?? AREA_IDS[0] ?? 'pilot';

/** The jury scenario stays on the pilot (architecture §18.5, DESIGN.md §10.1). */
export const JURY_AREA: string = DEFAULT_AREA;

/** No area is built at all: the only case where the dev mock grid is shown. */
export const NO_AREAS_BUILT = AREA_IDS.length === 0;

export const AREA_PARAM = 'area';

/** `?area=` → a built area; anything unknown (or absent) → the default area. */
export function resolveArea(param: string | null | undefined): string {
  return param && AREA_IDS.includes(param) ? param : DEFAULT_AREA;
}

export function areaFromSearch(search: string): string {
  return resolveArea(new URLSearchParams(search).get(AREA_PARAM));
}

/** The map address of an area: the default one keeps the short `/map`. */
export function areaHref(area: string): string {
  return area === DEFAULT_AREA ? '/map' : `/map?${AREA_PARAM}=${encodeURIComponent(area)}`;
}

/** Title from the registry in the interface language (kk falls back to ru, then to the id). */
export function registryTitle(area: string, lang: 'ru' | 'kk'): string {
  const entry = entries[area];
  return (lang === 'kk' ? entry?.title_kk : undefined) ?? entry?.title_ru ?? area;
}
