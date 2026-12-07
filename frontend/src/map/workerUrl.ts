/**
 * MapLibre 6 loads its worker from a sibling file next to the library module; after bundling
 * that file is not there, so the worker is shipped as a Vite asset and its URL set explicitly
 * (`setupMaplibre.ts`). A plain string: importing it does not pull MapLibre into a chunk, so the
 * preloader can fetch the worker while MapLibre itself is still downloading.
 */
import workerAsset from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

export const MAPLIBRE_WORKER_URL = new URL(workerAsset, window.location.href).href;
