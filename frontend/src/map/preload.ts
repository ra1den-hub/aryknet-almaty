/**
 * Flattens the map page waterfall. Without it the browser loads, one after another:
 * entry → map page chunk → data → MapLibre worker. `preloadMap()` starts all of them at once:
 * the page chunk, the map chunk (MapLibre), the files of the area in the address and the worker.
 *
 * Called when `/map` is rendered, on the hero in idle time and on hover/focus of "Open map".
 * Only the requested area is fetched: other areas are separate chunks, loaded when opened.
 * Idempotent; failures are left to the real imports, which show the error state and retry.
 */
import { areaFromSearch, NO_AREAS_BUILT } from '../data/areas';
import { loadAreaSources } from '../data/sources';
import { MAPLIBRE_WORKER_URL } from './workerUrl';

/** Upper bound for the idle wait on a busy page (the hero canvas animates continuously). */
const IDLE_TIMEOUT_MS = 2500;
/** Browsers without requestIdleCallback (Safari): after the hero's first paint has settled. */
const IDLE_FALLBACK_MS = 1500;

let started = false;

/** Into the HTTP cache without executing: the worker itself is created by MapLibre later. */
function prefetch(href: string): void {
  const link = document.createElement('link');
  link.rel = 'prefetch';
  link.href = href;
  document.head.append(link);
}

const ignore = () => undefined;

/** The area of the current address (the hero has none: the default area). */
export function preloadMap(): void {
  if (!NO_AREAS_BUILT) loadAreaSources(areaFromSearch(window.location.search)).catch(ignore);
  if (started) return;
  started = true;
  prefetch(MAPLIBRE_WORKER_URL);
  import('../pages/MapPage').catch(ignore);
  import('./MapView').catch(ignore);
}

/** Hero: warm the map while the visitor reads, without competing with the hero's own work. */
export function preloadMapWhenIdle(): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(preloadMap, { timeout: IDLE_TIMEOUT_MS });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(preloadMap, IDLE_FALLBACK_MS);
  return () => window.clearTimeout(id);
}
