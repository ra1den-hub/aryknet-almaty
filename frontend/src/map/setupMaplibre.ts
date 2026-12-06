/**
 * MapLibre 6 loads its worker from a sibling file next to the library module; after bundling
 * that file is not there, so the worker is shipped as a Vite asset and its URL set explicitly.
 * Local asset ⇒ also works offline.
 */
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

setWorkerUrl(new URL(workerUrl, window.location.href).href);
