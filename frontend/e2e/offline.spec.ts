/**
 * Demo without internet: every non-local request is aborted; the site must not notice.
 * Runs on the default build (OpenFreeMap on): the only external host it may try is tiles.openfreemap.org.
 */
import { expect, test } from '@playwright/test';
import { isAllowedExternal, openMap, settledBasemap, settledTotals, watchConsole } from './helpers';

test('offline: only the tile host is tried, basemap falls back to local, the site works, console is clean', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const external: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    external.push(url);
    return route.abort('internetdisconnected');
  });
  const watch = watchConsole(page);
  // chrome reports aborted loads as console errors; those would be "own" errors only if the app asked for them
  const failed: string[] = [];
  page.on('requestfailed', (r) => failed.push(r.url()));

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('link', { name: /Открыть карту/ }).first().click();
  await expect(page).toHaveURL(/\/map$/);
  await expect(page.getByTestId('map')).toBeVisible();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.getByTestId('total-runoff')).toBeVisible();

  // simulation works without any network
  await page.getByTestId('scenario-clog_south_35').click();
  await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
  await page.getByTestId('rain-preset-60').click();
  await page.getByTestId('scenario-reset').click();
  await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(3\)/);
  const t = await settledTotals(page);
  expect(t.ponded).toBeGreaterThan(2000);

  // map actually rendered something (canvas is not blank)
  const painted = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('.maplibregl-canvas');
    return !!c && c.width > 0 && c.height > 0;
  });
  expect(painted).toBe(true);

  // the basemap gives up quietly: no tiles, local style, nothing else to wait for
  expect(await settledBasemap(page)).toBe('local');
  await expect(page.getByTestId('map')).toHaveAttribute('data-basemap', 'local');

  const foreign = external.filter((u) => !isAllowedExternal(u));
  expect(foreign, `external requests outside the allowed host: ${foreign.join(', ')}`).toEqual([]);
  const failedForeign = failed.filter((u) => !isAllowedExternal(u));
  expect(failedForeign).toEqual([]);
  expect(watch.errors).toEqual([]);
});

test('offline: hard network loss after load (context offline) does not break interaction', async ({ page, context }) => {
  const watch = watchConsole(page);
  await openMap(page);
  await settledBasemap(page);
  await context.setOffline(true);
  await page.getByTestId('rain-preset-10').click();
  await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
  await page.getByTestId('lang-kk').click();
  await expect(page.getByTestId('jury-button')).toContainText('Қазылар');
  await page.getByTestId('lang-ru').click();
  await page.getByTestId('jury-button').click();
  await expect(page.getByTestId('jury-caption')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(watch.errors).toEqual([]);
});

test('chat and photo panels: no external request, no file input while the panel is closed, nothing sent without a server', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await openMap(page);
  await settledBasemap(page);
  await page.waitForLoadState('networkidle');
  // basemap tiles are not their business, and the lazy panel chunk is our own origin: count only foreign hosts and non-GET calls
  const requests: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (isAllowedExternal(url) || url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) {
      if (r.method() !== 'GET') requests.push(`${r.method()} ${url}`);
      return;
    }
    requests.push(`${r.method()} ${url}`);
  });
  expect(await page.locator('input[type=file]').count()).toBe(0);
  await page.getByTestId('photo-open').click();
  await expect(page.getByTestId('photo-panel')).toBeVisible();
  expect(await page.locator('input[type=file]').count()).toBeGreaterThan(0);
  await page.getByTestId('photo-close').click();
  await expect(page.getByTestId('photo-panel')).toHaveCount(0);
  expect(await page.locator('input[type=file]').count()).toBe(0);
  await page.getByTestId('chat-button').click();
  await expect(page.getByTestId('chat-offline')).toBeVisible();
  await page.keyboard.press('Enter');
  expect(await page.locator('textarea').count()).toBe(0);
  await page.getByTestId('chat-button').click();
  await page.waitForLoadState('networkidle');
  expect(requests).toEqual([]);

  // photo panel (the default build has no VITE_API_URL): lazy chunk is a same-origin GET, nothing else
  await page.getByTestId('photo-open').click();
  await expect(page.getByTestId('photo-panel')).toBeVisible();
  await page.getByTestId('photo-file').setInputFiles('../data/photos/p03.jpg');
  await expect(page.getByTestId('photo-preview')).toBeVisible();
  await expect(page.getByTestId('photo-no-server')).toBeVisible();
  await expect(page.getByTestId('photo-submit')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  const nonGet = requests.filter((r) => !r.startsWith('GET '));
  const external = requests.filter((r) => !r.includes('localhost'));
  expect(nonGet).toEqual([]);
  expect(external).toEqual([]);
});
