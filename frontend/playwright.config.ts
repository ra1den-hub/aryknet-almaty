import { defineConfig } from '@playwright/test';

/**
 * e2e for the built app (`vite preview`), not the dev server: that is what the jury opens.
 * Run: `npm run e2e` (builds and starts both previews itself; reuses servers already on the ports).
 *
 * Two builds of the same app, so that tests never flicker on late map tiles:
 * - `local`  (:4173, `VITE_BASEMAP=off`): no external request at all. Every functional / pixel / camera spec runs here.
 * - `basemap` (:4174, default build with OpenFreeMap): only `basemap.spec.ts` and `offline.spec.ts` run here,
 *   they know how to wait for tiles and allow exactly one external host.
 */
export const LOCAL_PORT = 4173;
export const BASEMAP_PORT = 4174;
const BASEMAP_SPECS = /(basemap|offline)\.spec\.ts$/;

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
    { name: 'local', testIgnore: BASEMAP_SPECS, use: { baseURL: `http://localhost:${LOCAL_PORT}` } },
    { name: 'basemap', testMatch: BASEMAP_SPECS, use: { baseURL: `http://localhost:${BASEMAP_PORT}` } },
  ],
  webServer: [
    {
      command: `npx tsc --noEmit -p tsconfig.json && ${serve('node_modules/.e2e/local', LOCAL_PORT, 'VITE_BASEMAP=off')}`,
      url: `http://localhost:${LOCAL_PORT}/map`,
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: serve('node_modules/.e2e/basemap', BASEMAP_PORT, 'VITE_BASEMAP=openfreemap'),
      url: `http://localhost:${BASEMAP_PORT}/map`,
      reuseExistingServer: true,
      timeout: 180_000,
    },
  ],
});
