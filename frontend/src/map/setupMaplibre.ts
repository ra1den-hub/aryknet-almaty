/**
 * Worker URL (see `workerUrl.ts`; local asset ⇒ also works offline) and an early worker start:
 * `prewarm()` creates the worker pool as soon as MapLibre is evaluated, so fetching and compiling
 * the 0.5 MB worker overlaps with the data and the first React render instead of following them.
 * The pool is kept for the life of the page and reused when the visitor returns to the map.
 */
import { prewarm, setWorkerUrl } from 'maplibre-gl';
import { MAPLIBRE_WORKER_URL } from './workerUrl';

setWorkerUrl(MAPLIBRE_WORKER_URL);
prewarm();
