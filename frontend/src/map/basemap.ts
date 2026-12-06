/**
 * Online/offline basemap detection (DESIGN.md §4.6): the raster is "online" once a tile
 * arrives; with no tile after BASEMAP_TIMEOUT_MS, a tile error, or navigator.onLine === false
 * the raster is hidden (no more requests) and the local schema stays. Coming back online
 * re-enables the raster without touching the graph layers.
 */
import type { Map as MapLibreMap, MapSourceDataEvent } from 'maplibre-gl';
import { BASEMAP_ENABLED, BASEMAP_TIMEOUT_MS, BG_STREET_OPACITY, LAYER, SRC, browserOffline } from './style';

/** `local`: no raster configured, the local schema is the basemap by design (no badge). */
export type BasemapState = 'pending' | 'online' | 'offline' | 'local';

/** MapLibre attaches `sourceId` to tile errors; the public event type does not declare it. */
export const isBasemapError = (e: object): boolean => (e as { sourceId?: unknown }).sourceId === SRC.carto;

export function watchBasemap(map: MapLibreMap, onChange: (state: BasemapState) => void): () => void {
  if (!BASEMAP_ENABLED) {
    onChange('local');
    return () => undefined;
  }
  let state: BasemapState = 'pending';
  let timer = 0;

  const apply = (next: BasemapState) => {
    if (next === state) return;
    state = next;
    const visible = next !== 'offline';
    if (map.getLayer(LAYER.carto)) map.setLayoutProperty(LAYER.carto, 'visibility', visible ? 'visible' : 'none');
    const opacity = next === 'online' ? BG_STREET_OPACITY.online : BG_STREET_OPACITY.offline;
    for (const id of [LAYER.bgMinor, LAYER.bgMajor]) if (map.getLayer(id)) map.setPaintProperty(id, 'line-opacity', opacity);
    onChange(next);
  };

  const arm = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (state !== 'online') apply('offline');
    }, BASEMAP_TIMEOUT_MS);
  };

  const onData = (e: MapSourceDataEvent) => {
    if (e.sourceId === SRC.carto && e.tile && state !== 'online') {
      window.clearTimeout(timer);
      apply('online');
    }
  };
  const onError = (e: object) => {
    if (isBasemapError(e) && state !== 'online') apply('offline');
  };
  const goOffline = () => apply('offline');
  const goOnline = () => {
    // Give the raster another chance: show it and wait for a tile.
    state = 'pending';
    if (map.getLayer(LAYER.carto)) map.setLayoutProperty(LAYER.carto, 'visibility', 'visible');
    onChange('pending');
    arm();
  };

  map.on('sourcedata', onData);
  map.on('error', onError);
  window.addEventListener('offline', goOffline);
  window.addEventListener('online', goOnline);
  if (browserOffline()) apply('offline');
  else arm();

  return () => {
    window.clearTimeout(timer);
    map.off('sourcedata', onData);
    map.off('error', onError);
    window.removeEventListener('offline', goOffline);
    window.removeEventListener('online', goOnline);
  };
}
