/**
 * City basemap lifecycle (`cityBasemap.ts`). Added after the first frame, so it never delays the
 * network or `data-ready`; MapLibre's `load` would otherwise wait for its tiles.
 *
 * - `navigator.onLine === false`: nothing is requested; it is added on the `online` event.
 * - no tile within BASEMAP_TIMEOUT_MS, a source error, or the `offline` event: its layers are hidden
 *   (a hidden source requests nothing) and the map looks exactly as the local style alone. Quietly:
 *   no badge, no console output. `online` gives it another chance.
 * - shown: the map may zoom out to the city (`minZoom.city`), and the outside-area mask moves above
 *   the local streets so everything outside the frame is dimmed alike ("model here, city around").
 *   maxBounds are not switched here: changing them re-constrains the camera, and the jury scenario
 *   must return to exactly the start frame (MapView sets city-wide bounds when the basemap is on).
 */
import type { Map as MapLibreMap, MapSourceDataEvent } from 'maplibre-gl';
import { BASEMAP_ENABLED, CITY_LAYER_IDS, CITY_SOURCE, CITY_SRC, cityLayers } from './cityBasemap';
import type { MapTokens } from './mapTokens';
import { LAYER, MASK_OPACITY } from './style';

/** `local`: the local style alone (disabled, offline or no tiles); `online`: tiles are drawn. */
export type BasemapState = 'local' | 'pending' | 'online';

export const BASEMAP_TIMEOUT_MS = 3000;

interface WatchOptions {
  tokens: MapTokens;
  minZoom: { local: number; city: number };
  onChange: (state: BasemapState) => void;
}

/** MapLibre attaches `sourceId` to source errors; the public event type does not declare it. */
export const isBasemapError = (e: object): boolean => (e as { sourceId?: unknown }).sourceId === CITY_SRC;

const browserOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

export function watchBasemap(map: MapLibreMap, { tokens, minZoom, onChange }: WatchOptions): () => void {
  if (!BASEMAP_ENABLED) {
    onChange('local');
    return () => undefined;
  }
  let state: BasemapState = 'local';
  let timer = 0;

  const setVisible = (visible: boolean) => {
    for (const id of CITY_LAYER_IDS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  };

  /** Over the city the mask sits above the local streets too, so outside the frame all is dimmed alike. */
  const setMask = (mode: keyof typeof MASK_OPACITY) => {
    if (!map.getLayer(LAYER.mask)) return;
    const before = mode === 'city' ? LAYER.frame : LAYER.river;
    if (map.getLayer(before)) map.moveLayer(LAYER.mask, before);
    map.setPaintProperty(LAYER.mask, 'fill-opacity', MASK_OPACITY[mode]);
  };

  const apply = (next: BasemapState) => {
    if (next === state) return;
    const wasOnline = state === 'online';
    state = next;
    if (next === 'local') {
      window.clearTimeout(timer);
      setVisible(false);
    }
    if (next === 'online') {
      map.setMinZoom(minZoom.city);
      setMask('city');
    } else if (wasOnline) {
      map.setMinZoom(minZoom.local);
      setMask('local');
    }
    onChange(next);
  };

  /** Under the local buildings (or, without them, under the mask): local data stays on top. */
  const add = () => {
    if (map.getSource(CITY_SRC)) return;
    map.addSource(CITY_SRC, CITY_SOURCE);
    const before = map.getLayer(LAYER.buildings) ? LAYER.buildings : LAYER.mask;
    for (const layer of cityLayers(tokens)) map.addLayer(layer, before);
  };

  let everOnline = false;
  const start = () => {
    if (state === 'online') return;
    add();
    setVisible(true);
    // Back online after tiles were drawn once: MapLibre still holds them, show them right away.
    if (everOnline) {
      apply('online');
      return;
    }
    apply('pending');
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (state === 'pending') apply('local');
    }, BASEMAP_TIMEOUT_MS);
  };

  const onData = (e: MapSourceDataEvent) => {
    if (e.sourceId === CITY_SRC && e.tile && state === 'pending') {
      window.clearTimeout(timer);
      everOnline = true;
      apply('online');
    }
  };
  // Before the first tile any basemap error means "no basemap"; later ones (a single tile) are ignored.
  const onError = (e: object) => {
    if (isBasemapError(e) && state === 'pending') apply('local');
  };
  const goOffline = () => apply('local');

  map.on('sourcedata', onData);
  map.on('error', onError);
  window.addEventListener('offline', goOffline);
  window.addEventListener('online', start);
  if (browserOffline()) onChange('local');
  else start();

  return () => {
    window.clearTimeout(timer);
    map.off('sourcedata', onData);
    map.off('error', onError);
    window.removeEventListener('offline', goOffline);
    window.removeEventListener('online', start);
  };
}
