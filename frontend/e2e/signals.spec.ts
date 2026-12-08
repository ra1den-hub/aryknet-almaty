/**
 * Live resident marks (project `live`: a backend address built in, live data on). GET /signals and
 * POST /analyze-photo are answered by `page.route`: no backend, no Claude key.
 */
import { expect, test } from '@playwright/test';
import { MOCK_API_URL } from '../playwright.config';
import { openMap, watchConsole } from './helpers';

const SIGNALS = `${MOCK_API_URL}/signals`;
const PHOTO_API = `${MOCK_API_URL}/analyze-photo`;
const PHOTO = '../data/photos/p03.jpg';
const PILOT = { latitude: 43.2456, longitude: 76.94801 };

// the weather banner of the same build: answered, so no test here reaches the network
test.beforeEach(async ({ page }) => {
  await page.route(/^https:\/\/api\.open-meteo\.com\//, (r) => r.fulfill({ status: 200, json: {} }));
});

const mark = (over: Record<string, unknown> = {}) => ({ lat: 43.2456, lon: 76.948, verdict: 'clean', area: 'pilot', age_s: 20, ...over });

test('marks from GET /signals are drawn with "N мин назад", in ru and kk; nothing else is asked', async ({ page }) => {
  const watch = watchConsole(page);
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(MOCK_API_URL)) requests.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  await page.route(SIGNALS, (r) =>
    r.fulfill({ json: { ttl_s: 600, signals: [mark(), mark({ lat: 43.2465, verdict: 'flooded', age_s: 190, area: null })] } }),
  );
  await openMap(page);
  const markers = page.getByTestId('signal-marker');
  await expect(markers).toHaveCount(2);
  await expect(markers.filter({ hasText: 'только что' })).toHaveAttribute('aria-label', 'Метка жителя: Почистить, только что');
  await expect(markers.filter({ hasText: '3 мин назад' })).toHaveAttribute('data-verdict', 'flooded');

  await page.getByTestId('lang-kk').click();
  await expect(markers.filter({ hasText: '3 мин бұрын' })).toBeVisible();

  expect(new Set(requests)).toEqual(new Set(['GET /signals']));
  expect(watch.errors).toEqual([]);
});

test('a failing /signals shows no marks and breaks nothing', async ({ page }) => {
  await page.route(SIGNALS, (r) => r.abort('failed'));
  await openMap(page);
  await expect(page.getByTestId('total-runoff')).toBeVisible();
  await expect(page.getByTestId('signal-marker')).toHaveCount(0);
});

test.describe('sharing', () => {
  test.use({ geolocation: PILOT, permissions: ['geolocation'] });

  test('the tick needs a point, sends share=true, and the own mark appears at once', async ({ page }) => {
    let polls = 0;
    let shared = false;
    await page.route(SIGNALS, (r) => {
      polls += 1;
      return r.fulfill({ json: { ttl_s: 600, signals: shared ? [mark({ age_s: 0 })] : [] } });
    });
    let form = '';
    await page.route(PHOTO_API, (r) => {
      form = r.request().postData() ?? '';
      shared = /name="share"\r\n\r\ntrue/.test(form);
      return r.fulfill({
        json: {
          is_aryk: true, verdict: 'clean', verdicts: ['clean'], classes: ['leaves'], k_clog: 0.7, culvert_narrowed: false,
          confidence: 'high', explanation: 'Листва в лотке.', model: 'm', source: 'ai', shared,
          location: { area: 'pilot', in_area: true, edge_id: 'a_n008_n014_R', street: 'Назарбаева', distance_m: 4 },
          privacy: { faces_blurred: 0, plates_blurred: 0 },
        },
      });
    });
    await openMap(page);
    await expect.poll(() => polls).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId('signal-marker')).toHaveCount(0);

    await page.getByTestId('photo-open').click();
    await page.getByTestId('photo-file').setInputFiles(PHOTO);
    await expect(page.getByTestId('photo-share')).toBeDisabled();
    await expect(page.getByTestId('photo-share-hint')).toHaveText('Чтобы показать метку, укажите место на карте');
    await page.getByTestId('photo-place-geo').click();
    await expect(page.getByTestId('photo-point')).toBeVisible();
    await expect(page.getByTestId('photo-share')).toBeEnabled();
    await expect(page.getByTestId('photo-share')).not.toBeChecked(); // opt-in
    await expect(page.getByTestId('photo-share-hint')).toContainText('±50 м');

    await page.getByTestId('photo-share').check();
    await page.getByTestId('photo-consent').check();
    const before = polls;
    await page.getByTestId('photo-submit').click();
    await expect(page.getByTestId('photo-shared')).toContainText('10 минут');
    expect(form).toMatch(/name="share"\r\n\r\ntrue/);
    await expect.poll(() => polls).toBeGreaterThan(before);
    await expect(page.getByTestId('signal-marker')).toHaveCount(1);
  });

  test('without the tick no share field is sent', async ({ page }) => {
    await page.route(SIGNALS, (r) => r.fulfill({ json: { ttl_s: 600, signals: [] } }));
    let form = '';
    await page.route(PHOTO_API, (r) => {
      form = r.request().postData() ?? '';
      return r.fulfill({ status: 503, json: { detail: 'photo_ai_unavailable' } });
    });
    await openMap(page);
    await page.getByTestId('photo-open').click();
    await page.getByTestId('photo-file').setInputFiles(PHOTO);
    await page.getByTestId('photo-place-geo').click();
    await page.getByTestId('photo-consent').check();
    await page.getByTestId('photo-submit').click();
    await expect.poll(() => form.length).toBeGreaterThan(0);
    expect(form).not.toMatch(/name="share"/);
  });
});
