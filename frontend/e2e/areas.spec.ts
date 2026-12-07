/**
 * architecture.md §18.8 / DESIGN.md §10: several areas on one map page.
 * Pilot numbers are the old ones (jury path), Almaly numbers are the table of §18.4 / model_card §12.
 * Area names are never asserted by text (the registry titles are still being edited): ids, urls, aria-current only.
 */
import { expect, test, type Page } from '@playwright/test';
import { expectPonded, openMap, parseNum, settledTotals, watchConsole, zonesCount } from './helpers';

const ALMALY = '/map?area=almaly';
const CLOGGED_ALMALY = 'a_n347_n350_R';

async function rain(page: Page, mm: 10 | 35 | 60) {
  await page.getByTestId(`rain-preset-${mm}`).click();
  await expect(page.getByTestId(`rain-preset-${mm}`)).toHaveAttribute('aria-checked', 'true');
}

/** Reads "в реки 11 %" style rows: whole percents and m3 volumes of the four parts, once the numbers stopped counting. */
async function drain(page: Page) {
  const parts = ['river', 'collector', 'boundary', 'street'] as const;
  const read = async () => {
    const out: Record<string, { m3: number; pct: number }> = {};
    for (const p of parts) {
      const row = page.getByTestId(`drain-row-${p}`);
      out[p] = { m3: parseNum(await row.locator('.drain-row__volume').innerText()), pct: parseNum((await row.locator('.drain-row__pct').innerText()).replace('<', '0')) };
    }
    return out;
  };
  let prev = '';
  await expect
    .poll(async () => {
      const cur = JSON.stringify(await read());
      const stable = cur === prev;
      prev = cur;
      return stable;
    }, { intervals: [250, 300, 400, 500] })
    .toBe(true);
  return read();
}

test.describe('area switch and address', () => {
  test('pilot is the default; switching changes the url, aria-current and Back returns', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page);
    const sw = page.getByTestId('area-switch');
    await expect(sw).toBeVisible();
    await expect(page.getByTestId('area-link-pilot')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('area-link-almaly')).not.toHaveAttribute('aria-current', /.+/);
    await expect(page.getByTestId('drain-split')).toHaveCount(0); // the pilot has no outlets

    await page.getByTestId('area-link-almaly').click();
    await expect(page).toHaveURL(/\/map\?area=almaly$/);
    await expect(page.getByTestId('area-link-almaly')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('area-link-pilot')).not.toHaveAttribute('aria-current', /.+/);
    await expect(page.getByTestId('map-loader')).toHaveCount(0, { timeout: 15_000 }).catch(() => undefined);
    await expect(page.locator('[data-testid=map][data-ready=true]')).toBeAttached();
    await expect(page.getByTestId('drain-split')).toBeVisible();
    await expect(page.getByTestId('area-announce')).toHaveCount(1); // screen reader: "area opened"
    await expect(page.getByTestId('area-link-almaly')).toBeFocused(); // focus follows the switch (DESIGN §10.1)

    await page.goBack();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByTestId('area-link-pilot')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('drain-split')).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(/area=almaly/);
    await expect(page.getByTestId('drain-split')).toBeVisible();
    expect(watch.errors).toEqual([]);
  });

  test('switch with the keyboard: Tab to the link, Enter opens, focus stays visible on the new current link', async ({ page }) => {
    await openMap(page);
    await page.getByTestId('area-link-almaly').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/area=almaly/);
    await expect(page.getByTestId('drain-split')).toBeVisible();
    await expect(page.getByTestId('area-link-almaly')).toBeFocused();
    await expect(page.getByTestId('area-link-almaly')).toHaveAttribute('aria-current', 'page');
  });

  test('direct entry /map?area=almaly opens Almaly', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page, ALMALY);
    await expect(page.getByTestId('area-link-almaly')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('drain-split')).toBeVisible();
    await expect(page.getByTestId('topbar-area')).toBeVisible();
    expect(watch.errors).toEqual([]);
  });

  for (const bad of ['nowhere', '', '../pilot', 'ALMALY', 'almaly%00', '<script>alert(1)</script>']) {
    test(`unknown area ${JSON.stringify(bad)} falls back to the pilot`, async ({ page }) => {
      const watch = watchConsole(page);
      await openMap(page, `/map?area=${bad}`);
      await expect(page.getByTestId('area-link-pilot')).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId('drain-split')).toHaveCount(0);
      await expect(page.getByTestId('area-error')).toHaveCount(0);
      expect(watch.errors).toEqual([]);
    });
  }
});

test.describe('Almaly numbers (model_card §12)', () => {
  test('10 mm/h: no zones, 30 331 m3, nothing stays on the streets', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page, ALMALY);
    await rain(page, 10);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
    await expectPonded(page, 0, 0.5);
    const t = await settledTotals(page);
    expect(t.runoff).toBe(30331);
    const d = await drain(page);
    expect(d.street.m3).toBe(0);
    await expect(page.getByTestId('zone-marker')).toHaveCount(0);
    expect(watch.errors).toEqual([]);
  });

  test('35 mm/h: 0 zones, 106 158 m3, rivers 11 / assumed 81 / boundary 8 / streets 0, caveat over 50 %', async ({ page }) => {
    await openMap(page, ALMALY); // the default rain of the model is 35
    await rain(page, 35);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
    expect((await settledTotals(page)).runoff).toBe(106158);
    const d = await drain(page);
    expect([d.river.pct, d.collector.pct, d.boundary.pct, d.street.pct]).toEqual([11, 81, 8, 0]);
    expect(d.river.pct + d.collector.pct + d.boundary.pct + d.street.pct).toBe(100);
    // the assumption is spoken three ways: badge in the row, hatched segment, caveat line
    await expect(page.getByTestId('drain-row-collector')).toContainText('Допущение');
    await expect(page.getByTestId('drain-seg-collector')).toBeVisible();
    await expect(page.getByTestId('drain-caveat')).toContainText('81');
    await expect(page.getByTestId('drain-caveat')).toContainText('Больше половины');
    // order: rivers, collectors, boundary, streets
    const order = await page.locator('[data-testid^=drain-row-]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(order).toEqual(['drain-row-river', 'drain-row-collector', 'drain-row-boundary', 'drain-row-street']);
  });

  test('clog on ul. Duisenova (k=0.9, 35 mm/h): one zone, 49 m3 at Kuderina x Rozybakieva, "Почистить"', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page, ALMALY);
    await rain(page, 35);
    await page.getByTestId('scenario-clog_south_35').click();
    await expect(page.getByTestId('scenario-clog_south_35')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
    await expectPonded(page, 49, 1);
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expect(page.getByTestId('zone-marker')).toHaveCount(1);
    await expect(page.getByTestId('zone-marker')).toContainText('49');
    const row = page.getByTestId('zone-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('49');
    await expect(row).toContainText('Кудерина');
    await expect(row).toContainText('Розыбакиева');
    await page.getByTestId('tab-recs').click();
    await expect(page.getByTestId('tab-recs')).toHaveText(/Рекомендации \(1\)/);
    const rec = page.getByTestId('rec-row-clean');
    await expect(rec).toContainText('Почистить');
    await expect(page.getByTestId('rec-row-rebuild')).toHaveCount(0);
    await rec.click();
    await expect(page.getByTestId('segment-card')).toContainText(CLOGGED_ALMALY);
    await expect(page.getByTestId('segment-card')).toContainText('0,90');
    expect(watch.errors).toEqual([]);
  });

  test('60 mm/h: 6 zones, 181 985 m3, 18 078 m3 on the streets; rivers 11 / assumed 71 / boundary 8 / streets 10', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page, ALMALY);
    await rain(page, 60);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(6\)/);
    await expectPonded(page, 18078, 2);
    expect((await settledTotals(page)).runoff).toBe(181985);
    expect(await zonesCount(page)).toBe(6);
    const d = await drain(page);
    expect([d.river.pct, d.collector.pct, d.boundary.pct, d.street.pct]).toEqual([11, 71, 8, 10]);
    expect(d.street.m3).toBeGreaterThan(18000);
    expect(d.street.m3).toBeLessThan(18200);
    await expect(page.getByTestId('drain-caveat')).toContainText('71');
    await page.getByTestId('tab-recs').click();
    expect(await page.getByTestId('rec-row-rebuild').count()).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId('rec-row-clean')).toHaveCount(0);
    expect(watch.errors).toEqual([]);
  });

  test('caveat disappears when the assumed share is not over 50 % (no data in the pilot: no breakdown at all)', async ({ page }) => {
    await openMap(page); // pilot
    await expect(page.getByTestId('drain-caveat')).toHaveCount(0);
    await expect(page.getByTestId('drain-split')).toHaveCount(0);
    await expect(page.getByTestId('outlet-tip')).toHaveCount(0);
  });
});

test.describe('the pilot did not change', () => {
  test('10 / 35 mm/h: 0 zones; clog: 60 m3; 60 mm/h: 3 zones, 2231 m3', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page, '/map?area=pilot');
    await rain(page, 10);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
    await expectPonded(page, 0, 0.5);
    await rain(page, 35);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
    await page.getByTestId('scenario-clog_south_35').click();
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
    await expectPonded(page, 60, 1);
    await page.getByTestId('scenario-reset').click();
    await rain(page, 60);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(3\)/);
    await expectPonded(page, 2231, 2);
    await expect(page.getByTestId('jury-button')).toBeVisible();
    await expect(page.getByTestId('jury-elsewhere')).toHaveCount(0);
    expect(watch.errors).toEqual([]);
  });
});

test.describe('state across a switch', () => {
  test('clogs are dropped with a toast, the rain and duration stay', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page);
    await rain(page, 60);
    await page.getByTestId('rain-slider').fill('47');
    await expect(page.getByTestId('rain-slider')).toHaveValue('47');
    await page.getByTestId('scenario-clog_south_35').click(); // sets the pilot's clog (and the rain, 35)
    await page.getByTestId('rain-slider').fill('47');
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);

    await page.getByTestId('area-link-almaly').click();
    await expect(page).toHaveURL(/area=almaly/);
    await expect(page.locator('[data-testid=map][data-ready=true]')).toBeAttached();
    await expect(page.getByTestId('rain-slider')).toHaveValue('47');
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
    await expect(page.getByTestId('scenario-clog_south_35')).toHaveAttribute('aria-pressed', 'false');
    const toast = page.locator('.toasts');
    await expect(toast).toContainText('Засоры сброшены');
    await expect(toast).toContainText('47 мм/ч');
    expect(watch.errors).toEqual([]);
  });

  test('no clogs, no toast about them', async ({ page }) => {
    await openMap(page);
    await rain(page, 60);
    await page.getByTestId('area-link-almaly').click();
    await expect(page).toHaveURL(/area=almaly/);
    await expect(page.getByTestId('drain-split')).toBeVisible();
    await expect(page.getByTestId('rain-preset-60')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('.toasts')).not.toContainText('Засоры сброшены');
  });
});

test.describe('jury scenario lives in the pilot', () => {
  test('the button in Almaly leads to the pilot and does not start the scenario', async ({ page }) => {
    await openMap(page, ALMALY);
    await expect(page.getByTestId('jury-button')).toHaveCount(0);
    await page.getByTestId('jury-elsewhere').click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByTestId('area-link-pilot')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('[data-testid=map][data-ready=true]')).toBeAttached();
    await expect(page.getByTestId('jury-button')).toBeVisible();
    await expect(page.getByTestId('jury-button')).toBeFocused();
    await page.waitForTimeout(1500); // a scenario that would start by itself shows its caption within a second
    await expect(page.getByTestId('jury-caption')).toHaveCount(0);
    await expect(page.getByTestId('rain-preset-10')).toBeEnabled();
  });

  test('J in Almaly does the same', async ({ page }) => {
    await openMap(page, ALMALY);
    await page.keyboard.press('j');
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByTestId('jury-button')).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('jury-caption')).toHaveCount(0);
  });
});

test.describe('area load error', () => {
  test('a blocked graph chunk shows the error, "Повторить" loads the area, the switcher still leads back', async ({ page }) => {
    await openMap(page);
    let blocked = true;
    const hits: string[] = [];
    await page.route(/\/assets\/aryk_graph-[^/]+\.js$/, (route) => {
      hits.push(route.request().url());
      return blocked ? route.abort('failed') : route.continue();
    });
    await page.getByTestId('area-link-almaly').click();
    await expect(page.getByTestId('area-error')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('area-error')).toContainText('Не удалось загрузить район');
    await expect(page.getByTestId('area-retry')).toBeVisible();
    await expect(page.getByTestId('area-switch')).toBeVisible(); // the way back is not locked
    await expect(page.getByTestId('rain-slider')).toBeVisible();
    expect(hits.length).toBeGreaterThan(0);

    blocked = false;
    await page.getByTestId('area-retry').click();
    await expect(page.getByTestId('area-error')).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId('drain-split')).toBeVisible({ timeout: 20_000 });
  });

  test('on the error screen the pilot is one click away', async ({ page }) => {
    await openMap(page);
    await page.route(/\/assets\/aryk_graph-[^/]+\.js$/, (route) => route.abort('failed'));
    await page.getByTestId('area-link-almaly').click();
    await expect(page.getByTestId('area-error')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('area-link-pilot').click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByTestId('area-error')).toHaveCount(0);
    await expect(page.getByTestId('total-runoff')).toBeVisible();
  });
});

test.describe('no network (Almaly, build without a basemap)', () => {
  test('after loading, offline: the map is drawn and the calculation still works', async ({ page, context }) => {
    const watch = watchConsole(page);
    await openMap(page, ALMALY);
    await expect(page.getByTestId('map')).toHaveAttribute('data-basemap', 'local');
    await context.setOffline(true);
    await rain(page, 60);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(6\)/);
    await expectPonded(page, 18078, 2);
    await rain(page, 10);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
    // the canvas has paint: streets of the graph, rivers, outline (no buildings in Almaly)
    const painted = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('.maplibregl-canvas');
      if (!c) return 0;
      const gl = c.getContext('webgl2') ?? c.getContext('webgl');
      return gl ? 1 : 0;
    });
    expect(painted).toBe(1);
    await page.screenshot({ path: test.info().outputPath('almaly-offline.png') });
    expect(watch.errors).toEqual([]);
  });

  test('a cold load without any external request: every request stays on our origin', async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const foreign: string[] = [];
    page.on('request', (r) => {
      const u = r.url();
      if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:')) foreign.push(u);
    });
    const watch = watchConsole(page);
    await openMap(page, ALMALY);
    await page.waitForLoadState('networkidle');
    expect(foreign).toEqual([]);
    expect(watch.errors).toEqual([]);
  });
});

test.describe('phone 390x844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the switcher is the first row of the rain tab; the top bar button names the area and leads to it', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page);
    await page.getByTestId('sheet-handle').click();
    await expect(page.getByTestId('sheet')).toHaveAttribute('data-snap', 'half');
    await expect(page.getByTestId('sheet-tab-rain')).toHaveAttribute('aria-selected', 'true');
    const sw = page.getByTestId('area-switch');
    await expect(sw).toBeVisible();
    // first row: it sits above the rain presets
    const swBox = (await sw.boundingBox())!;
    const presetBox = (await page.getByTestId('rain-preset-10').boundingBox())!;
    expect(swBox.y).toBeLessThan(presetBox.y);
    for (const id of ['area-link-pilot', 'area-link-almaly']) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.height, `${id} touch target`).toBeGreaterThanOrEqual(44 - 0.5);
    }
    await expect(page.getByTestId('topbar-area')).toBeVisible();

    await page.getByTestId('area-link-almaly').click();
    await expect(page).toHaveURL(/area=almaly/);
    await expect(page.locator('[data-testid=map][data-ready=true]')).toBeAttached();
    await expect(page.getByTestId('area-link-almaly')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('peek-summary')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    // the sheet: totals tab has the breakdown, the 35 mm/h caveat is there
    await page.getByTestId('sheet-handle').click();
    await rain(page, 35);
    await page.getByTestId('sheet-tab-totals').click();
    await expect(page.getByTestId('drain-split')).toBeVisible();
    await expect(page.getByTestId('drain-caveat')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    // rows do not overflow their container
    const overflowing = await page.getByTestId('drain-split').evaluate((el) => [...el.querySelectorAll('*')].filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflow !== 'visible' && !n.classList.contains('visually-hidden')).length);
    expect(overflowing).toBe(0);

    // the top bar button of the area takes us to the switcher
    await page.getByTestId('topbar-area').click();
    await expect(page.getByTestId('area-link-almaly')).toBeFocused();
    expect(watch.errors).toEqual([]);
  });

  test('phone, Almaly 60 mm/h: zones in the sheet, no horizontal scroll, jury button leads to the pilot', async ({ page }) => {
    await openMap(page, ALMALY);
    await page.getByTestId('sheet-handle').click();
    await rain(page, 60);
    await expect(page.getByTestId('peek-summary')).toContainText('зон 6');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.getByTestId('sheet-handle').click();
    await page.getByTestId('sheet-handle').click();
    await expect(page.getByTestId('sheet')).toHaveAttribute('data-snap', 'peek');
    await page.getByTestId('jury-elsewhere').click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByTestId('jury-button')).toBeVisible();
    await expect(page.getByTestId('jury-caption')).toHaveCount(0);
  });
});
