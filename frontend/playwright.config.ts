import { defineConfig } from '@playwright/test';

/**
 * e2e for the built app (`vite preview`), not the dev server: that is what the jury opens.
 * Run: `npx playwright test` (starts build + preview itself; reuses a server already on :4173).
 * Needs the `@playwright/test` dev dependency (not yet listed in package.json — see QA report).
 */
const PORT = 4173;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: 'off',
  },
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/map`,
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
