/**
 * Photo check with a backend address built in (project `api`, `VITE_API_URL=http://localhost:8000`).
 * /analyze-photo is answered by `page.route`: no backend, no Claude key. Based on Rin's draft.
 * architecture.md §18.7: location.area decides where the clog can be applied.
 */
import { expect, test, type Page } from '@playwright/test';
import { MOCK_API_URL } from '../playwright.config';
import { expectPonded, openMap, watchConsole } from './helpers';

const PHOTO = '../data/photos/p03.jpg';
const API = `${MOCK_API_URL}/analyze-photo`;
const PILOT = { latitude: 43.2456, longitude: 76.94801 }; // on a_n008_n014_R
const ALMALY = { latitude: 43.253827, longitude: 76.88697 }; // mid-point of a_n347_n350_R (ul. Duisenova)
const CITY = { latitude: 43.1572, longitude: 77.0583 }; // outside every built area

const answer = (over: Record<string, unknown> = {}) => ({
  is_aryk: true,
  verdict: 'clean',
  verdicts: ['clean'],
  classes: ['leaves', 'litter'],
  k_clog: 0.9,
  culvert_narrowed: false,
  confidence: 'medium',
  explanation: 'Лоток забит листвой и мусором.',
  location: { area: 'pilot', in_area: true, in_pilot: true, edge_id: 'a_n008_n014_R', street: 'Назарбаева', distance_m: 4.2 },
  model: 'claude-opus-5-5',
  source: 'ai',
  ...over,
});

const almalyAnswer = (over: Record<string, unknown> = {}) =>
  answer({ location: { area: 'almaly', in_area: true, in_pilot: false, edge_id: 'a_n347_n350_R', street: 'Дуйсенова', distance_m: 3.1 }, ...over });

async function fill(page: Page, { geo = true } = {}) {
  await page.getByTestId('photo-open').click();
  await expect(page.getByTestId('photo-panel')).toBeVisible();
  await page.getByTestId('photo-file').setInputFiles(PHOTO);
  await expect(page.getByTestId('photo-preview')).toBeVisible();
  if (geo) {
    await page.getByTestId('photo-place-geo').click();
    await expect(page.getByTestId('photo-point')).toBeVisible();
  }
}

async function submit(page: Page) {
  await page.getByTestId('photo-consent').check();
  await page.getByTestId('photo-submit').click();
}

test.describe('pilot', () => {
  test.use({ geolocation: PILOT, permissions: ['geolocation'] });

  test('200 "Почистить" in the pilot: apply sets the clog, the map shows the zone; undo; Esc returns focus', async ({ page }) => {
    const watch = watchConsole(page);
    await page.route(API, (r) => r.fulfill({ json: answer() }));
    await openMap(page);
    await fill(page);
    await expect(page.getByTestId('photo-submit')).toBeDisabled(); // consent first
    await submit(page);
    await expect(page.getByTestId('photo-verdict')).toHaveText('Почистить');
    await expect(page.getByTestId('photo-ai-note')).toContainText('может ошибаться');
    await expect(page.getByTestId('photo-kclog')).toContainText('90');
    await expect(page.getByTestId('photo-area')).toBeVisible();
    await expect(page.getByTestId('photo-other')).toHaveCount(0);
    await page.getByTestId('photo-apply').click();
    await expect(page.getByTestId('photo-applied')).toBeVisible();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expect.poll(() => page.getByTestId('zone-marker').count()).toBeGreaterThan(0);
    await page.getByTestId('photo-undo').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('photo-panel')).toHaveCount(0);
    await expect(page.getByTestId('photo-open')).toBeFocused();
    expect(watch.errors).toEqual([]);
  });

  test('a pilot photo seen from Almaly offers to open the pilot', async ({ page }) => {
    await page.route(API, (r) => r.fulfill({ json: answer() }));
    await openMap(page, '/map?area=almaly');
    await fill(page);
    await submit(page);
    await expect(page.getByTestId('photo-other')).toBeVisible();
    await expect(page.getByTestId('photo-apply')).toHaveCount(0);
    await page.getByTestId('photo-apply-elsewhere').click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByTestId('area-link-pilot')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expectPonded(page, 60, 1);
  });

  test('outside every area: a resident signal on the city map, nothing to apply', async ({ page, context }) => {
    await context.setGeolocation(CITY);
    await page.route(API, (r) =>
      r.fulfill({
        json: answer({
          verdict: 'repair',
          verdicts: ['repair'],
          classes: ['culvert_inlet'],
          culvert_narrowed: true,
          location: { area: null, in_area: false, in_pilot: false, edge_id: null, street: null, distance_m: null },
        }),
      }),
    );
    await openMap(page);
    await fill(page);
    await submit(page);
    await expect(page.getByTestId('photo-city')).toContainText('Сигнал принят');
    await expect(page.getByTestId('photo-culvert')).toContainText('узкая труба');
    await expect(page.getByTestId('photo-apply')).toHaveCount(0);
    await expect(page.getByTestId('photo-apply-elsewhere')).toHaveCount(0);
  });

  test('503 photo_ai_unavailable: manual estimate, applicable in the pilot', async ({ page }) => {
    await page.route(API, (r) => r.fulfill({ status: 503, json: { detail: 'photo_ai_unavailable' } }));
    await openMap(page);
    await fill(page);
    await submit(page);
    await expect(page.getByTestId('photo-unavailable')).toContainText('недоступна в этой версии');
    await expect(page.getByTestId('photo-manual-badge')).toContainText(/оценка человека/i);
    await page.getByTestId('photo-manual-90').click();
    await page.getByTestId('photo-apply').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
  });

  for (const [status, body, headers, text] of [
    [413, { detail: 'photo_too_large' }, {}, 'до 8 МБ'],
    [415, { detail: 'unsupported_image' }, {}, 'JPEG'],
    [403, { detail: 'origin_not_allowed' }, {}, 'ArykNet'],
    [422, { detail: [{ loc: ['body', 'lat'], msg: 'x', type: 'x' }] }, {}, 'координаты'],
    [429, { detail: 'busy' }, { 'Retry-After': '30', 'Access-Control-Expose-Headers': 'Retry-After' }, 'через 30'],
    [502, { detail: 'photo_ai_refused' }, {}, 'отказался'],
  ] as const) {
    test(`${status} ${JSON.stringify(body)}: clear text`, async ({ page }) => {
      await page.route(API, (r) => r.fulfill({ status, json: body, headers: { ...headers } }));
      await openMap(page);
      await fill(page, { geo: false });
      await submit(page);
      await expect(page.getByTestId('photo-error')).toContainText(text);
    });
  }

  test('cancel while the AI thinks', async ({ page }) => {
    await page.route(API, () => new Promise(() => {}));
    await openMap(page);
    await fill(page, { geo: false });
    await submit(page);
    await expect(page.getByTestId('photo-loading')).toBeVisible();
    await page.getByTestId('photo-cancel').click();
    await expect(page.getByTestId('photo-submit')).toBeVisible();
  });
});

test.describe('Almaly', () => {
  test.use({ geolocation: ALMALY, permissions: ['geolocation'] });

  test('a photo with a point in Almaly, taken in the pilot: "open and apply" gives the clog and the zone there', async ({ page }) => {
    const watch = watchConsole(page);
    let body: string | null = null;
    await page.route(API, (r) => {
      body = r.request().postData();
      return r.fulfill({ json: almalyAnswer() });
    });
    await openMap(page); // the pilot
    await expect(page.getByTestId('area-link-pilot')).toHaveAttribute('aria-current', 'page');
    await fill(page);
    await submit(page);
    await expect(page.getByTestId('photo-verdict')).toHaveText('Почистить');
    expect(body).not.toBeNull();
    // the point of a photo outside the open area: no "apply here", a button naming the other area
    await expect(page.getByTestId('photo-other')).toBeVisible();
    await expect(page.getByTestId('photo-apply')).toHaveCount(0);
    const apply = page.getByTestId('photo-apply-elsewhere');
    await expect(apply).toBeEnabled();
    await expect(apply).toContainText('Открыть');
    await expect(apply).toContainText('применить засор');
    await expect(apply).toContainText('90');
    await apply.click();

    await expect(page).toHaveURL(/\/map\?area=almaly$/);
    await expect(page.getByTestId('area-link-almaly')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('[data-testid=map][data-ready=true]')).toBeAttached();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
    await expectPonded(page, 49, 1);
    await expect(page.getByTestId('zone-marker')).toHaveCount(1);
    await expect(page.locator('.toasts')).toContainText('Засор 90');
    await expect(page.locator('.toasts')).toContainText('Дуйсенова');
    await page.getByTestId('tab-recs').click();
    await expect(page.getByTestId('rec-row-clean')).toContainText('Почистить');
    expect(watch.errors).toEqual([]);
  });

  test('already in Almaly: the photo applies right here, undo clears it', async ({ page }) => {
    await page.route(API, (r) => r.fulfill({ json: almalyAnswer() }));
    await openMap(page, '/map?area=almaly');
    await fill(page);
    await submit(page);
    await expect(page.getByTestId('photo-area')).toBeVisible();
    await expect(page.getByTestId('photo-other')).toHaveCount(0);
    await page.getByTestId('photo-apply').click();
    await expect(page.getByTestId('photo-applied')).toBeVisible();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
    await expectPonded(page, 49, 1);
    await page.getByTestId('photo-undo').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
  });

  test('the photo clog is for its own area: leaving for the pilot drops it', async ({ page }) => {
    await page.route(API, (r) => r.fulfill({ json: almalyAnswer() }));
    await openMap(page);
    await fill(page);
    await submit(page);
    await page.getByTestId('photo-apply-elsewhere').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await page.getByTestId('area-link-pilot').click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.locator('[data-testid=map][data-ready=true]')).toBeAttached();
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
    await expect(page.locator('.toasts')).toContainText('Засоры сброшены');
  });

  test('a point inside Almaly but 500 m from any aryk: the area opens, no clog is invented, a toast says so', async ({ page, context }) => {
    await context.setGeolocation({ latitude: 43.256126, longitude: 76.894734 }); // inside the outline, far from the net
    await page.route(API, (r) =>
      r.fulfill({ json: almalyAnswer({ location: { area: 'almaly', in_area: true, edge_id: null, street: null, distance_m: null } }) }),
    );
    await openMap(page);
    await fill(page);
    await submit(page);
    await expect(page.getByTestId('photo-other')).toBeVisible();
    await page.getByTestId('photo-apply-elsewhere').click();
    await expect(page).toHaveURL(/area=almaly/);
    await expect(page.locator('[data-testid=map][data-ready=true]')).toBeAttached();
    await expect(page.locator('.toasts')).toContainText('арыка нет');
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
  });
});
