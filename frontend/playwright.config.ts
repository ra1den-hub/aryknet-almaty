import { defineConfig } from '@playwright/test';

/**
 * e2e for the built app (`vite preview`), not the dev server: that is what the jury opens.
 * Run: `npm run e2e` (builds and starts all four previews itself; reuses servers already on the ports).
 *
 * Four builds of the same app, so that tests never flicker on late map tiles and the photo API is mocked per build:
 * - `local`  (:4173, `VITE_BASEMAP=off`): no external request at all. Every functional / pixel / camera spec runs here.
 * - `api`   (:4175, `VITE_BASEMAP=off` + `VITE_API_URL`): only `photo-api.spec.ts` and `chat-api.spec.ts`; /analyze-photo and /chat are mocked in the browser.
 * - `photo`  (:4176, `VITE_BASEMAP=off VITE_API_URL=http://localhost:8799`): the AI path of the photo check, only `photo.spec.ts`
 *   (its "no server" describe runs in `local`, the one with the API in `photo`). The API is mocked per test with page.route.
 * - `basemap` (:4174, default build with OpenFreeMap): only `basemap.spec.ts` and `offline.spec.ts` run here,
 *   they know how to wait for tiles and allow exactly one external host.
 * - `live` (:4177, `VITE_BASEMAP=off` + `VITE_API_URL`, live data on): resident marks (GET /signals) and the real
 *   weather, answered with `page.route`. Every other build sets `VITE_LIVE_DATA=off`: no polling, no extra requests.
 */
export const LOCAL_PORT = 4173;
export const BASEMAP_PORT = 4174;
export const API_PORT = 4175;
/** The address the `api` build is told to call; the specs answer it with `page.route`, no backend is started. */
export const MOCK_API_URL = 'http://localhost:8000';
export const PHOTO_PORT = 4176;
/** The photo build points at this address; no backend runs there, `photo.spec.ts` answers `POST /analyze-photo` with page.route. */
export const PHOTO_API = 'http://localhost:8799';
export const LIVE_PORT = 4177;
const LIVE_SPECS = /(signals|weather)\.spec\.ts$/;
const BASEMAP_SPECS = /(basemap|offline)\.spec\.ts$/;
const API_SPECS = /(photo|chat)-api\.spec\.ts$/;
const PHOTO_SPEC = /photo\.spec\.ts$/;

/** Output goes to node_modules/.e2e (git-ignored, and `npm run build` cannot wipe it under a running preview). */
const serve = (outDir: string, port: number, env: string) =>
  `${env} npx vite build --outDir ${outDir} --emptyOutDir && npx vite preview --bypass-lock --outDir ${outDir} --port ${port} --strictPort`;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  use: { viewport: { width: 1440, height: 900 }, trace: 'off' },
  projects: [
    { name: 'local', testIgnore: [BASEMAP_SPECS, API_SPECS, LIVE_SPECS], use: { baseURL: `http://localhost:${LOCAL_PORT}` } },
    { name: 'basemap', testMatch: BASEMAP_SPECS, use: { baseURL: `http://localhost:${BASEMAP_PORT}` } },
    { name: 'api', testMatch: API_SPECS, use: { baseURL: `http://localhost:${API_PORT}` } },
    { name: 'photo', testMatch: PHOTO_SPEC, use: { baseURL: `http://localhost:${PHOTO_PORT}` } },
    { name: 'live', testMatch: LIVE_SPECS, use: { baseURL: `http://localhost:${LIVE_PORT}` } },
  ],
  webServer: [
    {
      command: `npx tsc --noEmit -p tsconfig.json && ${serve('node_modules/.e2e/local', LOCAL_PORT, 'VITE_BASEMAP=off VITE_LIVE_DATA=off')}`,
      url: `http://localhost:${LOCAL_PORT}/map`,
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: serve('node_modules/.e2e/basemap', BASEMAP_PORT, 'VITE_BASEMAP=openfreemap VITE_LIVE_DATA=off'),
      url: `http://localhost:${BASEMAP_PORT}/map`,
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: serve('node_modules/.e2e/api', API_PORT, `VITE_BASEMAP=off VITE_LIVE_DATA=off VITE_API_URL=${MOCK_API_URL}`),
      url: `http://localhost:${API_PORT}/map`,
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: serve('node_modules/.e2e/photo', PHOTO_PORT, `VITE_BASEMAP=off VITE_LIVE_DATA=off VITE_API_URL=${PHOTO_API}`),
      url: `http://localhost:${PHOTO_PORT}/map`,
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: serve('node_modules/.e2e/live', LIVE_PORT, `VITE_BASEMAP=off VITE_API_URL=${MOCK_API_URL}`),
      url: `http://localhost:${LIVE_PORT}/map`,
      reuseExistingServer: true,
      timeout: 180_000,
    },
  ],
});
