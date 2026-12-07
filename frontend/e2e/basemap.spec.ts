/** OpenFreeMap city basemap (default build, :4174): online state, zoom out to the city, start frame untouched. */
import { expect, test, type Page } from '@playwright/test';
import { isAllowedExternal, openMap, settledBasemap, watchConsole } from './helpers';

const LOCAL_BUILD = 'http://localhost:4173'; // same app built with VITE_BASEMAP=off (see playwright.config.ts)

async function scale(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.maplibregl-ctrl-scale');
    return el ? `${el.style.width}|${el.textContent}` : 'none';
  });
}

async function settleScale(page: Page): Promise<string> {
  let prev = '';
  await expect
    .poll(async () => {
      const cur = await scale(page);
      const stable = cur === prev;
      prev = cur;
      return stable;
    }, { intervals: [400, 400, 400, 500, 500] })
    .toBe(true);
  return scale(page);
}

/** Metres per scale-bar label, e.g. "2 km" -> 2000, "500 m" -> 500 (ru/kk labels are not used here: unit letter is taken). */
const scaleMetres = (s: string): number => {
  const m = s.split('|')[1]?.replace(/\s/g, '').match(/^(\d+(?:[.,]\d+)?)(км|km|к|m|м)/i);
  if (!m) throw new Error(`cannot read scale "${s}"`);
  return Number(m[1]!.replace(',', '.')) * (/^(км|km)/i.test(m[2]!) ? 1000 : 1);
};

test('basemap: tiles come only from the allowed host and the state becomes online', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const tileHosts = new Set<string>();
  const foreign: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (url.startsWith(origin) || /^(data|blob):/.test(url)) return;
    if (isAllowedExternal(url)) tileHosts.add(new URL(url).hostname);
    else foreign.push(url);
  });
  const watch = watchConsole(page);
  await openMap(page);
  const state = await settledBasemap(page);
  test.skip(state !== 'online', 'sandbox has no route to tiles.openfreemap.org: online state cannot be checked here');
  await expect(page.getByTestId('map')).toHaveAttribute('data-basemap', 'online');
  expect(tileHosts.size).toBeGreaterThan(0);
  expect(foreign, `requests outside tiles.openfreemap.org: ${foreign.join(', ')}`).toEqual([]);
  expect(watch.errors).toEqual([]);
});

test('basemap: start frame is the same as without the basemap, zoom out reaches the city', async ({ page, browser }) => {
  const watch = watchConsole(page);
  await openMap(page);
  const state = await settledBasemap(page);
  test.skip(state !== 'online', 'sandbox has no route to tiles.openfreemap.org: online state cannot be checked here');
  const startScale = await settleScale(page);

  // the same app without the basemap: identical start camera
  const ref = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await ref.goto(`${LOCAL_BUILD}/map`);
    await expect(ref.locator('[data-testid=map][data-ready=true]')).toBeAttached();
    expect(await settleScale(ref), 'start frame differs from the build without the basemap').toBe(startScale);
  } finally {
    await ref.close();
  }

  // zoom out with the control until the scale stops growing: the city is wider than the aryk network
  // second button of the map controls = zoom out (aria-label is localised)
  const out = page.locator('.map-controls .btn-icon').nth(1);
  await expect(out).toBeVisible();
  let width = scaleMetres(startScale);
  for (let i = 0; i < 6; i++) {
    await out.click();
    const next = scaleMetres(await settleScale(page));
    if (next <= width) break;
    width = next;
  }
  expect(width, 'zoom out did not go beyond the start frame').toBeGreaterThan(scaleMetres(startScale));
  await expect(page.getByTestId('map')).toHaveAttribute('data-basemap', 'online');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  expect(watch.errors).toEqual([]);
});
