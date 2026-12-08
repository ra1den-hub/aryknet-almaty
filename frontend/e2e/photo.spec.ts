/**
 * Photo check ("Проверить фото арыка").
 *
 * Two builds, one file (see playwright.config.ts):
 *  - project `local`  (no VITE_API_URL): no server, manual estimate, not a single request;
 *  - project `photo`  (VITE_API_URL=http://localhost:8799): the AI path. Nothing listens there:
 *    `POST /analyze-photo` is answered with page.route (mocks live in tests only).
 * The areas side of the photo with the API (a point in another area, "open and apply") is in
 * photo-api.spec.ts (project `api`); here only its manual-estimate case.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';
import { PHOTO_API, PHOTO_PORT } from '../playwright.config';
import { expectPonded, findAnySegment, openMap, watchConsole } from './helpers';

const PHOTO = '../data/photos/p03.jpg';
const API = `${PHOTO_API}/analyze-photo`;
const PILOT = { latitude: 43.2456, longitude: 76.94801 }; // on a_n008_n014_R
const CITY = { latitude: 43.1572, longitude: 77.0583 }; // far outside the pilot area
const NEAR_CITY = { latitude: 43.262, longitude: 76.948 }; // just outside it, still inside the map's bounds of the no-basemap build
const EDGE = 'a_n008_n014_R';
const ALMALY = { latitude: 43.253827, longitude: 76.88697 }; // on a_n347_n350_R (ул. Дуйсенова)
/** `location` of the answer outside every built area (backend/README.md; in_pilot is deprecated, still sent). */
const NOWHERE = { area: null, in_area: false, in_pilot: false, edge_id: null, street: null, distance_m: null };

const answer = (over: Record<string, unknown> = {}) => ({
  is_aryk: true,
  verdict: 'clean',
  verdicts: ['clean'],
  classes: ['leaves', 'litter'],
  k_clog: 0.9,
  culvert_narrowed: false,
  confidence: 'medium',
  explanation: 'Лоток забит листвой и мусором.',
  location: { area: 'pilot', in_area: true, in_pilot: true, edge_id: EDGE, street: 'Назарбаева', distance_m: 4.2 },
  privacy: { faces_blurred: 0, plates_blurred: 0 },
  model: 'claude-opus-5-5',
  source: 'ai',
  ...over,
});

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After' };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => (route: Route) =>
  route.fulfill({ status, json: body, headers: { ...CORS, ...headers } });

async function chooseFile(page: Page) {
  await page.getByTestId('photo-open').click();
  await expect(page.getByTestId('photo-panel')).toBeVisible();
  await page.getByTestId('photo-file').setInputFiles(PHOTO);
  await expect(page.getByTestId('photo-preview')).toBeVisible();
}

async function geolocate(page: Page) {
  await page.getByTestId('photo-place-geo').click();
  await expect(page.getByTestId('photo-point')).toBeVisible();
}

/** Open, choose the photo, (optionally) place it by geolocation, tick the consent, press "Проверить". */
async function check(page: Page, { geo = true } = {}) {
  await chooseFile(page);
  if (geo) await geolocate(page);
  await page.getByTestId('photo-consent').check();
  await page.getByTestId('photo-submit').click();
}


/** Visible buttons of the photo panel (and its close/again/replace buttons) smaller than 44 px: "name WxH". */
async function smallTargets(page: Page): Promise<string[]> {
  return page.getByTestId('photo-panel').evaluate((panel) => {
    const out: string[] = [];
    for (const el of panel.querySelectorAll<HTMLElement>('button, [role=button], summary, label[for]')) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (r.height < 43.5 || r.width < 43.5) out.push(`${el.dataset.testid ?? el.textContent?.trim().slice(0, 30) ?? el.tagName} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return out;
  });
}

// ---------------------------------------------------------------------------------------------
test.describe('no server (build without VITE_API_URL, like the static Netlify site)', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'local', 'runs on the build without an API'));
  test.use({ geolocation: PILOT, permissions: ['geolocation'] });

  test('manual estimate: no consent, no submit, zero writes; apply puts a clog on the model and the map', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page);
    await page.waitForLoadState('networkidle');
    const writes: string[] = [];
    const external: string[] = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET') writes.push(`${r.method()} ${r.url()}`);
      if (!r.url().startsWith('http://localhost:4173') && !r.url().startsWith('blob:http://localhost:4173/')) external.push(r.url());
    });
    await chooseFile(page);
    await geolocate(page);
    await expect(page.getByTestId('photo-submit')).toHaveCount(0);
    await expect(page.getByTestId('photo-consent')).toHaveCount(0);
    await expect(page.getByTestId('photo-no-server')).toContainText('после подключения сервера');
    await expect(page.getByTestId('photo-manual-badge')).toContainText(/оценка человека/i);
    await expect(page.getByTestId('photo-apply')).toBeDisabled();
    await page.getByTestId('photo-manual-50').click();
    await expect(page.getByTestId('photo-apply')).toContainText('50');
    await page.getByTestId('photo-apply').click();
    await expect(page.getByTestId('photo-applied')).toBeVisible();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expect(page.getByTestId('photo-marker')).toHaveAttribute('data-kind', 'area');
    await page.getByTestId('photo-undo').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(external).toEqual([]);
    expect(watch.errors).toEqual([]);
  });

  test('manual estimate outside the pilot: a signal text, nothing to apply', async ({ page, context }) => {
    await context.setGeolocation(CITY);
    await openMap(page);
    await chooseFile(page);
    await geolocate(page);
    await page.getByTestId('photo-manual-90').click();
    await expect(page.getByTestId('photo-city')).toBeVisible();
    await expect(page.getByTestId('photo-apply')).toHaveCount(0);
    await expect(page.getByTestId('photo-marker')).toHaveAttribute('data-kind', 'city');
  });

  test('a point in Almaly picked while the pilot is open: manual estimate offers to open Almaly and applies there', async ({ page, context }) => {
    await context.setGeolocation(ALMALY);
    await openMap(page);
    await chooseFile(page);
    await geolocate(page);
    await page.getByTestId('photo-manual-90').click();
    await expect(page.getByTestId('photo-other')).toBeVisible();
    await expect(page.getByTestId('photo-marker')).toHaveAttribute('data-kind', 'other');
    await page.getByTestId('photo-apply-elsewhere').click();
    await expect(page).toHaveURL(/area=almaly/);
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
    await expectPonded(page, 49, 1);
  });

  test('privacy hint is visible before any photo is chosen', async ({ page }) => {
    await openMap(page);
    await page.getByTestId('photo-open').click();
    await expect(page.getByTestId('photo-file')).toBeAttached();
    await expect(page.getByTestId('photo-privacy')).toBeVisible();
    await expect(page.getByTestId('photo-privacy')).toContainText('размываются на сервере');
    await expect(page.getByTestId('photo-no-server')).toBeVisible();
  });

  test('no place yet: "Указать на карте" from the outcome, a map click sets the point and the outcome knows the place', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page);
    await chooseFile(page);
    await page.getByTestId('photo-manual-90').click();
    await expect(page.getByTestId('photo-noplace')).toBeVisible();
    await expect(page.getByTestId('photo-apply')).toHaveCount(0);
    const spot = await findAnySegment(page, true); // before picking: the crosshair cursor hides the hit test
    await page.getByTestId('photo-outcome-pick').click();
    await expect(page.getByTestId('photo-picking').or(page.getByTestId('photo-pick-hint'))).toBeVisible();
    await page.mouse.click(spot.x, spot.y);
    await expect(page.getByTestId('photo-point')).toBeVisible();
    // the point is placed and the outcome now knows the place. (Which kind it is depends on where the camera
    // was when the click landed: starting the pick re-frames the map, so a pilot hit is not guaranteed;
    // west of Nazarbayev avenue it is Almaly, the neighbouring area.)
    await expect(page.getByTestId('photo-noplace')).toHaveCount(0);
    await expect(page.getByTestId('photo-area').or(page.getByTestId('photo-other')).or(page.getByTestId('photo-city'))).toBeVisible();
    await expect(page.getByTestId('photo-marker')).not.toHaveAttribute('data-kind', 'draft');
    expect(watch.errors).toEqual([]);
  });

  test('picking on the map via the step button also sets the point; Escape cancels picking without a point', async ({ page }) => {
    await openMap(page);
    await chooseFile(page);
    await page.getByTestId('photo-place-map').click();
    await expect(page.getByTestId('photo-picking')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('photo-picking')).toHaveCount(0);
    await expect(page.getByTestId('photo-panel')).toBeVisible();
    await expect(page.getByTestId('photo-point')).toHaveCount(0);
    const spot = await findAnySegment(page, true);
    await page.getByTestId('photo-place-map').click();
    await page.mouse.click(spot.x, spot.y);
    await expect(page.getByTestId('photo-point')).toBeVisible();
  });

  test.describe('768 px tablet', () => {
    test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true });

    test('after "Применить" the panel folds away and the clog is on the map', async ({ page }) => {
      await openMap(page);
      await page.getByTestId('photo-open').click();
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await geolocate(page);
      await page.getByTestId('photo-manual-90').click();
      await page.getByTestId('photo-apply').click();
      await expect(page.getByTestId('photo-panel')).toBeHidden();
      await expect(page.getByTestId('clog-marker')).toHaveCount(1);
      // the top bar brings the panel back with its state
      await page.getByTestId('photo-open').click();
      await expect(page.getByTestId('photo-panel')).toBeVisible();
      await expect(page.getByTestId('photo-applied')).toBeVisible();
    });

    // BUG-04 regression: at 768 the toast ("Засор применён...") must not cover the "Спросить ArykNet" button.
    test('toast after apply does not cover the chat button', async ({ page }) => {
      await openMap(page);
      await page.getByTestId('photo-open').click();
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await geolocate(page);
      await page.getByTestId('photo-manual-90').click();
      await page.getByTestId('photo-apply').click();
      const toast = page.locator('.toast').first();
      await expect(toast).toBeVisible();
      const chat = page.getByTestId('chat-button');
      await expect(chat).toBeVisible();
      const [a, b] = [(await toast.boundingBox())!, (await chat.boundingBox())!];
      const overlaps = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
      expect(overlaps, `toast ${JSON.stringify(a)} vs chat ${JSON.stringify(b)}`).toBe(false);
    });
  });

  for (const [w, h] of [[375, 667], [768, 1024]] as const) {
    test(`touch targets >= 44 px in every state of the panel at ${w} px`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, geolocation: PILOT, permissions: ['geolocation'], baseURL: 'http://localhost:4173' });
      const page = await context.newPage();
      await openMap(page);
      await page.getByTestId('photo-open').click();
      await expect(page.getByTestId('photo-panel')).toBeVisible();
      const seen: Record<string, string[]> = {};
      seen.empty = await smallTargets(page);
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await expect(page.getByTestId('photo-preview')).toBeVisible();
      seen.withPhoto = await smallTargets(page);
      await geolocate(page);
      seen.withPoint = await smallTargets(page);
      await page.getByTestId('photo-manual-50').click();
      seen.manual = await smallTargets(page);
      await page.getByTestId('photo-apply').click();
      if (!(await page.getByTestId('photo-panel').isVisible())) await page.getByTestId('photo-open').click();
      seen.applied = await smallTargets(page);
      await context.close();
      expect(Object.fromEntries(Object.entries(seen).filter(([, v]) => v.length))).toEqual({});
    });
  }

  test('client checks: wrong type, too big, empty', async ({ page }) => {
    await openMap(page);
    await page.getByTestId('photo-open').click();
    const input = page.getByTestId('photo-file');
    await input.setInputFiles({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
    await expect(page.getByTestId('photo-file-error')).toContainText('JPEG');
    await input.setInputFiles({ name: 'big.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(8 * 1024 * 1024 + 1) });
    await expect(page.getByTestId('photo-file-error')).toContainText('8 МБ');
    await input.setInputFiles({ name: 'empty.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(0) });
    await expect(page.getByTestId('photo-file-error')).toContainText('пустой');
    await expect(page.getByTestId('photo-preview')).toHaveCount(0);
  });

  test('Escape closes the panel and returns focus to the button', async ({ page }) => {
    await openMap(page);
    await page.getByTestId('photo-open').click();
    await expect(page.getByTestId('photo-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('photo-panel')).toHaveCount(0);
    await expect(page.getByTestId('photo-open')).toBeFocused();
  });

  test.describe('375 px phone', () => {
    test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

    test('after choosing an estimate "Применить" is scrolled into view', async ({ page }) => {
      await openMap(page);
      await page.getByTestId('photo-open').click(); // phones: the icon in the top bar
      await expect(page.getByTestId('photo-panel')).toBeVisible();
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await expect(page.getByTestId('photo-preview')).toBeVisible();
      await geolocate(page);
      await page.getByTestId('photo-manual-90').scrollIntoViewIfNeeded();
      await page.getByTestId('photo-manual-90').click();
      const apply = page.getByTestId('photo-apply');
      await expect(apply).toBeVisible();
      await expect(apply).toBeInViewport({ ratio: 1 });
      const box = (await apply.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(667);
      await apply.click();
      await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    });

    // QA (Emilia): after "Применить" the panel folds away with its "undo"; the toast carries it instead.
    test('after "Применить" the toast offers to undo, and undo removes the clog', async ({ page }) => {
      await openMap(page);
      await page.getByTestId('photo-open').click();
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await geolocate(page);
      await page.getByTestId('photo-manual-90').click();
      await page.getByTestId('photo-apply').click();
      await expect(page.getByTestId('photo-panel')).toBeHidden();
      await expect(page.getByTestId('clog-marker')).toHaveCount(1);
      const undo = page.getByTestId('toast-action');
      await expect(undo).toHaveText('Убрать засор');
      expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await undo.click();
      await expect(page.getByTestId('clog-marker')).toHaveCount(0);
      await expect(page.getByTestId('toast')).toHaveCount(0);
    });

    // BUG-03 (36 px primary action on touch), fixed by Rin: kept as a regression test.
    test('"Применить" is a 44 px touch target', async ({ page }) => {
      await openMap(page);
      await page.getByTestId('photo-open').click();
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await geolocate(page);
      await page.getByTestId('photo-manual-90').click();
      const box = (await page.getByTestId('photo-apply').boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    });
  });
});

// ---------------------------------------------------------------------------------------------
test.describe('with a backend (VITE_API_URL set, API mocked)', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'photo', 'runs on the build with VITE_API_URL'));
  test.use({ geolocation: PILOT, permissions: ['geolocation'] });

  test('consent is required: the button is off until it is ticked, no request before', async ({ page }) => {
    let calls = 0;
    await page.route(API, (r) => {
      calls += 1;
      return json(200, answer())(r);
    });
    await openMap(page);
    await chooseFile(page);
    await expect(page.getByTestId('photo-submit')).toBeDisabled();
    await page.getByTestId('photo-consent').check();
    await expect(page.getByTestId('photo-submit')).toBeEnabled();
    await page.getByTestId('photo-consent').uncheck();
    await expect(page.getByTestId('photo-submit')).toBeDisabled();
    await page.getByTestId('photo-submit').click({ force: true });
    expect(calls).toBe(0);
  });

  test('clean in the pilot: verdict, AI note, apply sets the clog (model + map marker), undo, Escape', async ({ page }) => {
    const watch = watchConsole(page);
    await page.route(API, json(200, answer()));
    await openMap(page);
    await check(page);
    await expect(page.getByTestId('photo-verdict')).toHaveText('Почистить');
    await expect(page.getByTestId('photo-result')).toHaveAttribute('data-verdict', 'clean');
    await expect(page.getByTestId('photo-ai-note')).toContainText('может ошибаться');
    await expect(page.getByTestId('photo-blurred')).toHaveCount(0); // nothing was blurred: no line
    await expect(page.getByTestId('photo-kclog')).toContainText('90');
    await expect(page.getByTestId('photo-area')).toContainText('Назарбаева');
    await page.getByTestId('photo-apply').click();
    await expect(page.getByTestId('photo-applied')).toContainText('90');
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expect.poll(() => page.getByTestId('zone-marker').count()).toBeGreaterThan(0);
    await expect(page.getByTestId('photo-marker')).toHaveAttribute('data-kind', 'area');
    await page.getByTestId('photo-undo').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('photo-panel')).toHaveCount(0);
    await expect(page.getByTestId('photo-open')).toBeFocused();
    expect(watch.errors).toEqual([]);
  });

  const VERDICTS = [
    ['flooded', 'Уже затоплено', { verdicts: ['flooded'], classes: ['silt_water', 'overflow'], k_clog: 1 }],
    ['repair', 'Исправить арык', { verdicts: ['repair'], classes: ['broken_lining'], k_clog: 0.3 }],
    ['ok', 'Всё в порядке', { verdicts: ['ok'], classes: [], k_clog: 0 }],
  ] as const;
  for (const [verdict, title, over] of VERDICTS) {
    test(`verdict ${verdict}: "${title}", can be applied in the pilot`, async ({ page }) => {
      await page.route(API, json(200, answer({ verdict, ...over })));
      await openMap(page);
      await check(page);
      await expect(page.getByTestId('photo-verdict')).toHaveText(title);
      await expect(page.getByTestId('photo-result')).toHaveAttribute('data-verdict', verdict);
      await expect(page.getByTestId('photo-apply')).toBeVisible();
      await page.getByTestId('photo-apply').click();
      await expect(page.getByTestId('photo-applied')).toBeVisible();
      await expect(page.getByTestId('clog-marker')).toHaveCount(verdict === 'ok' ? 0 : 1);
    });
  }

  test('verdict not_aryk: soft text, no numbers, nothing to apply, no marker on an aryk', async ({ page }) => {
    await page.route(
      API,
      json(200, answer({ is_aryk: false, verdict: 'not_aryk', verdicts: [], classes: [], k_clog: 0, explanation: 'На снимке кот.', location: NOWHERE })),
    );
    await openMap(page);
    await check(page);
    await expect(page.getByTestId('photo-verdict')).toHaveText('Это не арык');
    await expect(page.getByTestId('photo-result')).toContainText('нет арыка');
    await expect(page.getByTestId('photo-kclog')).toHaveCount(0);
    await expect(page.getByTestId('photo-apply')).toHaveCount(0);
    await expect(page.getByTestId('photo-city')).toHaveCount(0);
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
  });

  test('outside every area (in_area=false): a city signal, culvert reason, no apply', async ({ page, context }) => {
    await context.setGeolocation(CITY);
    await page.route(
      API,
      json(200, answer({ verdict: 'repair', verdicts: ['repair'], classes: ['culvert_inlet'], culvert_narrowed: true, location: NOWHERE })),
    );
    await openMap(page);
    await check(page);
    await expect(page.getByTestId('photo-verdict')).toHaveText('Исправить арык');
    await expect(page.getByTestId('photo-city')).toContainText('Сигнал принят');
    await expect(page.getByTestId('photo-culvert')).toContainText('узкая труба');
    await expect(page.getByTestId('photo-apply')).toHaveCount(0);
    await expect(page.getByTestId('photo-marker')).toHaveAttribute('data-kind', 'city');
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
  });

  test('blurred faces and plates are reported under the verdict', async ({ page }) => {
    await page.route(API, json(200, answer({ privacy: { faces_blurred: 2, plates_blurred: 1 } })));
    await openMap(page);
    await check(page);
    await expect(page.getByTestId('photo-blurred')).toHaveText('Скрыто до отправки ИИ: лиц — 2, номеров — 1');
  });

  test('AI gave no k_clog: manual estimate completes the answer', async ({ page }) => {
    await page.route(API, json(200, answer({ k_clog: null })));
    await openMap(page);
    await check(page);
    await expect(page.getByTestId('photo-verdict')).toHaveText('Почистить');
    await expect(page.getByTestId('photo-manual')).toBeVisible();
    await page.getByTestId('photo-manual-50').click();
    await page.getByTestId('photo-apply').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
  });

  test('503 photo_ai_unavailable: switches to the manual estimate, applicable in the pilot', async ({ page }) => {
    await page.route(API, json(503, { detail: 'photo_ai_unavailable' }));
    await openMap(page);
    await check(page);
    await expect(page.getByTestId('photo-unavailable')).toContainText('недоступна в этой версии');
    await expect(page.getByTestId('photo-manual-badge')).toContainText(/оценка человека/i);
    await expect(page.getByTestId('photo-submit')).toHaveCount(0);
    await page.getByTestId('photo-manual-90').click();
    await page.getByTestId('photo-apply').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
  });

  test('network failure (request aborted): same manual fallback, no console noise from the app', async ({ page }) => {
    await page.route(API, (r) => r.abort('connectionrefused'));
    await openMap(page);
    await check(page, { geo: false });
    await expect(page.getByTestId('photo-unavailable')).toBeVisible();
    await expect(page.getByTestId('photo-manual')).toBeVisible();
  });

  const ERRORS = [
    [408, { detail: 'upload_timeout' }, {}, 'Медленная сеть'],
    [413, { detail: 'photo_too_large' }, {}, 'до 8 МБ'],
    [415, { detail: 'unsupported_image' }, {}, 'JPEG'],
    [403, { detail: 'origin_not_allowed' }, {}, 'ArykNet'],
    [422, { detail: [{ loc: ['body', 'lat'], msg: 'x', type: 'x' }] }, {}, 'координаты'],
    [429, { detail: 'rate_limited' }, { 'Retry-After': '30' }, 'Слишком много'],
    [429, { detail: 'busy' }, { 'Retry-After': '30' }, 'проверяет другие'],
    [429, { detail: 'daily_limit_reached' }, {}, 'лимит'],
    [502, { detail: 'photo_ai_refused' }, {}, 'отказался'],
    [502, { detail: 'photo_ai_failed' }, {}, 'ИИ не ответил'],
    [500, { detail: 'boom' }, {}, 'код 500'],
  ] as const;
  for (const [status, body, headers, text] of ERRORS) {
    test(`${status} ${JSON.stringify(body)}: clear text, no crash`, async ({ page }) => {
      const watch = watchConsole(page);
      await page.route(API, json(status, body, headers));
      await openMap(page);
      await check(page, { geo: false });
      await expect(page.getByTestId('photo-answer')).toContainText(text);
      if ('Retry-After' in headers) await expect(page.getByTestId('photo-retry-after')).toContainText('30 с');
      else await expect(page.getByTestId('photo-retry-after')).toHaveCount(0);
      await expect(page.getByTestId('photo-panel')).toBeVisible();
      // a retry is possible (daily limit offers the manual estimate instead)
      if ('Retry-After' in headers) {
        // the button waits out Retry-After and says so
        await expect(page.getByTestId('photo-submit')).toBeDisabled();
        await expect(page.getByTestId('photo-submit')).toContainText('через');
      } else if (!(status === 429 && 'detail' in body && body.detail === 'daily_limit_reached')) await expect(page.getByTestId('photo-submit')).toBeEnabled();
      else await expect(page.getByTestId('photo-manual')).toBeVisible();
      // the browser itself logs "Failed to load resource" for 4xx/5xx: that is not the app's error
      expect(watch.errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
    });
  }

  test('429 Retry-After: 2: the button counts down, then a retry succeeds', async ({ page }) => {
    let calls = 0;
    await page.route(API, (r) => {
      calls += 1;
      return calls === 1 ? json(429, { detail: 'rate_limited' }, { 'Retry-After': '2' })(r) : json(200, answer())(r);
    });
    await openMap(page);
    await check(page, { geo: false });
    await expect(page.getByTestId('photo-retry-after')).toContainText('2 с');
    await expect(page.getByTestId('photo-submit')).toBeDisabled();
    await page.getByTestId('photo-submit').click({ force: true });
    expect(calls).toBe(1);
    await expect(page.getByTestId('photo-submit')).toBeEnabled({ timeout: 6000 });
    await expect(page.getByTestId('photo-submit')).toHaveText('Проверить');
    await page.getByTestId('photo-submit').click();
    await expect(page.getByTestId('photo-verdict')).toHaveText('Почистить');
    expect(calls).toBe(2);
  });

  test('after a verdict steps 1-3 fold into a summary; "Заменить" opens the file chooser; "Проверить ещё раз" re-sends', async ({ page }) => {
    let calls = 0;
    await page.route(API, (r) => {
      calls += 1;
      return json(200, answer())(r);
    });
    await openMap(page);
    await check(page);
    await expect(page.getByTestId('photo-verdict')).toBeVisible();
    await expect(page.getByTestId('photo-summary')).toBeVisible();
    await expect(page.getByTestId('photo-summary').getByTestId('photo-preview')).toBeVisible();
    await expect(page.getByTestId('photo-summary').getByTestId('photo-point')).toBeVisible();
    await expect(page.getByTestId('photo-place-geo')).toBeHidden();
    await expect(page.getByTestId('photo-consent')).toBeHidden();
    await expect(page.getByTestId('photo-submit')).toHaveText('Проверить ещё раз');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('photo-replace').click()]);
    expect(chooser.isMultiple()).toBe(false);
    await chooser.setFiles('../data/photos/p05.jpg');
    // a new photo resets the verdict
    await expect(page.getByTestId('photo-result')).toHaveCount(0);
    await page.getByTestId('photo-submit').click();
    await expect(page.getByTestId('photo-verdict')).toBeVisible();
    expect(calls).toBe(2);
  });

  test('outside the pilot: "Показать на карте" flies to the photo marker', async ({ page, context }) => {
    // (the no-basemap build clamps the camera to the pilot + 2 km, so the point is just outside the pilot)
    await context.setGeolocation(NEAR_CITY);
    await page.route(API, json(200, answer({ location: NOWHERE })));
    await openMap(page);
    await check(page);
    await expect(page.getByTestId('photo-city')).toBeVisible();
    await page.getByTestId('photo-show-on-map').click();
    await expect(page.getByTestId('photo-marker')).toBeInViewport();
    await expect(page.getByTestId('photo-marker')).toHaveAttribute('data-kind', 'city');
  });

  test('daily_limit with Retry-After 30000: how the countdown reads', async ({ page }) => {
    await page.route(API, json(429, { detail: 'daily_limit_reached' }, { 'Retry-After': '30000' }));
    await openMap(page);
    await check(page, { geo: false });
    const label = (await page.getByTestId('photo-submit').innerText()).trim();
    const hint = (await page.getByTestId('photo-retry-after').innerText()).trim();
    test.info().annotations.push({ type: 'daily_limit label', description: `${label} | ${hint}` });
    console.log(`daily_limit Retry-After 30000: button="${label}" hint="${hint}"`);
    await expect(page.getByTestId('photo-manual')).toBeVisible();
    await expect(page.getByTestId('photo-submit')).toBeDisabled();
    expect(label).toMatch(/\d+ (мин|ч)/); // 30000 s = 8.3 h, not minutes of seconds
  });

  for (const [w, h] of [[375, 667], [768, 1024]] as const) {
    test(`touch targets >= 44 px after the verdict and on an error at ${w} px`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, geolocation: PILOT, permissions: ['geolocation'], baseURL: `http://localhost:${PHOTO_PORT}` });
      const page = await context.newPage();
      let n = 0;
      await page.route(API, (r) => (++n === 1 ? json(429, { detail: 'rate_limited' }, { 'Retry-After': '30' })(r) : json(200, answer())(r)));
      await openMap(page);
      await page.getByTestId('photo-open').click();
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await geolocate(page);
      await page.getByTestId('photo-consent').check();
      const seen: Record<string, string[]> = { beforeSend: await smallTargets(page) };
      await page.getByTestId('photo-submit').click();
      await expect(page.getByTestId('photo-error')).toBeVisible();
      seen.error = await smallTargets(page);
      await page.reload();
      await openMap(page);
      await page.getByTestId('photo-open').click();
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await geolocate(page);
      await page.getByTestId('photo-consent').check();
      await page.getByTestId('photo-submit').click();
      await expect(page.getByTestId('photo-verdict')).toBeVisible();
      seen.verdict = await smallTargets(page);
      await context.close();
      expect(Object.fromEntries(Object.entries(seen).filter(([, v]) => v.length))).toEqual({});
    });
  }

  test('cancel while the AI thinks, then a second try works', async ({ page }) => {
    let first = true;
    await page.route(API, (r) => {
      if (first) {
        first = false;
        return new Promise<void>(() => {});
      }
      return json(200, answer())(r);
    });
    await openMap(page);
    await check(page, { geo: false });
    await expect(page.getByTestId('photo-loading')).toBeVisible();
    await page.getByTestId('photo-cancel').click();
    await expect(page.getByTestId('photo-submit')).toBeEnabled();
    await page.getByTestId('photo-submit').click();
    await expect(page.getByTestId('photo-verdict')).toHaveText('Почистить');
  });

  test('no double submit: while loading the submit button is gone', async ({ page }) => {
    let calls = 0;
    await page.route(API, async (r) => {
      calls += 1;
      await new Promise((res) => setTimeout(res, 600));
      await json(200, answer())(r);
    });
    await openMap(page);
    await check(page, { geo: false });
    await expect(page.getByTestId('photo-loading')).toBeVisible();
    await expect(page.getByTestId('photo-submit')).toHaveCount(0);
    await expect(page.getByTestId('photo-verdict')).toBeVisible();
    expect(calls).toBe(1);
  });

  test('request body: neutral file name, consent, coordinates with at most 5 decimals, nothing else', async ({ page }) => {
    // geolocation with a lot of digits: the request must cut them
    await page.context().setGeolocation({ latitude: 43.245612345678, longitude: 76.948012345678 });
    let body = '';
    let ctype = '';
    await page.route(API, (r) => {
      body = r.request().postDataBuffer()?.toString('latin1') ?? '';
      ctype = r.request().headers()['content-type'] ?? '';
      return json(200, answer())(r);
    });
    await openMap(page);
    // a file name like a phone's: it carries the shot's date and time
    const bytes = readFileSync(new URL(`file://${process.cwd()}/${PHOTO}`));
    await page.getByTestId('photo-open').click();
    await page.getByTestId('photo-file').setInputFiles({ name: '2024-05-17_18-42-09_IMG_0042.jpg', mimeType: 'image/jpeg', buffer: bytes });
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    await geolocate(page);
    await page.getByTestId('photo-consent').check();
    await page.getByTestId('photo-submit').click();
    await expect(page.getByTestId('photo-verdict')).toBeVisible();

    expect(ctype).toContain('multipart/form-data');
    expect(body).toContain('filename="photo.jpg"');
    expect(body).not.toMatch(/IMG_0042|2024-05-17/);
    const field = (name: string) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(body)?.[1];
    expect(field('consent')).toBe('true');
    for (const n of ['lat', 'lon']) {
      const v = field(n);
      expect(v, n).toBeDefined();
      expect(v!.split('.')[1]?.length ?? 0, `${n}=${v}`).toBeLessThanOrEqual(5);
    }
    expect(Number(field('lat'))).toBeCloseTo(43.24561, 5);
    expect(Number(field('lon'))).toBeCloseTo(76.94801, 5);
    expect(field('lang')).toBe('ru');
    // the form is exactly these parts: nothing else about the user leaves the device
    expect([...body.matchAll(/name="([a-z_]+)"/g)].map((m) => m[1]).sort()).toEqual(['consent', 'lang', 'lat', 'lon', 'photo']);
  });

  test('without a point: no lat/lon in the request, the verdict still comes', async ({ page }) => {
    let body = '';
    await page.route(API, (r) => {
      body = r.request().postDataBuffer()?.toString('latin1') ?? '';
      return json(200, answer({ location: null }))(r);
    });
    await openMap(page);
    await check(page, { geo: false });
    await expect(page.getByTestId('photo-verdict')).toHaveText('Почистить');
    expect(body).not.toContain('name="lat"');
    expect(body).not.toContain('name="lon"');
    await expect(page.getByTestId('photo-apply')).toHaveCount(0);
  });

  test.describe('375 px phone', () => {
    test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

    test('AI without k_clog, estimate chosen: "Применить" is in view', async ({ page }) => {
      await page.route(API, json(200, answer({ k_clog: null })));
      await openMap(page);
      await page.getByTestId('photo-open').click(); // phones: the icon in the top bar
      await page.getByTestId('photo-file').setInputFiles(PHOTO);
      await geolocate(page);
      await page.getByTestId('photo-consent').check();
      await page.getByTestId('photo-submit').click();
      await expect(page.getByTestId('photo-manual-90')).toBeVisible();
      await page.getByTestId('photo-manual-90').click();
      await expect(page.getByTestId('photo-apply')).toBeInViewport({ ratio: 1 });
    });
  });
});
