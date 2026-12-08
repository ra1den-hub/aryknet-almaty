/**
 * "Сейчас в Алматы" (project `live`: live data on). Open-Meteo is answered by `page.route`: no network.
 */
import { expect, test, type Page } from '@playwright/test';
import { openMap, watchConsole } from './helpers';

const OPEN_METEO = /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/;
const hours = Array.from({ length: 24 }, (_, i) => `2026-12-08T${String((14 + i) % 24).padStart(2, '0')}:00`);
const zeros = () => Array.from({ length: 24 }, () => 0);

function meteo({ t = 10, rainNow = 0, snowDepth = 0, hourlyRain = zeros() } = {}) {
  return {
    current: { time: '2026-12-08T14:15', interval: 900, temperature_2m: t, precipitation: rainNow, rain: rainNow, showers: 0, snowfall: 0, snow_depth: snowDepth },
    hourly: { time: hours, precipitation: hourlyRain, rain: hourlyRain, showers: zeros(), snowfall: zeros(), temperature_2m: zeros().map(() => t) },
  };
}

async function answer(page: Page, body: unknown, status = 200) {
  // the marks of residents are not part of these tests
  await page.route('**/signals', (r) => r.fulfill({ json: { ttl_s: 600, signals: [] } }));
  await page.route(OPEN_METEO, (r) => r.fulfill({ status, json: body }));
}

test('frost: the banner says so, "Открыть симулятор" folds it to a chip that brings it back; the choice survives a reload', async ({ page }) => {
  const watch = watchConsole(page);
  await answer(page, meteo({ t: -4.4, snowDepth: 0.08 }));
  await openMap(page);
  const banner = page.getByTestId('weather-banner');
  await expect(banner).toHaveAttribute('data-kind', 'frost');
  await expect(banner).toContainText('Сейчас в Алматы');
  await expect(banner).toContainText('−4,4 °C');
  await expect(page.getByTestId('weather-state')).toHaveText('Мороз: дождевого стока нет');
  await expect(banner).toContainText('снежный покров 8 см');
  await expect(page.getByTestId('weather-show')).toHaveCount(0);
  // real time: frost, no rain — the model runs on 0 mm/h instead of the default 35
  await expect(page.getByTestId('rain-slider')).toHaveValue('0');
  await expect(page.getByTestId('weather-live-model')).toContainText('0 мм/ч');

  await page.getByTestId('weather-to-sim').click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByTestId('weather-chip')).toContainText('Реальная погода');
  // the simulator keeps the rain until the user changes it
  await page.getByTestId('rain-slider').fill('60');
  await page.reload();
  await expect(page.getByTestId('weather-chip')).toBeVisible();
  await page.getByTestId('weather-chip').click();
  await expect(page.getByTestId('weather-banner')).toBeVisible();
  await expect(page.getByTestId('rain-slider')).toHaveValue('0');
  expect(watch.errors).toEqual([]);
});

test('rain expected: "Показать на модели" puts it into the simulation and opens the simulator', async ({ page }) => {
  const rain = zeros();
  rain[4] = 6.4;
  await answer(page, meteo({ t: 8, hourlyRain: rain }));
  await openMap(page);
  await expect(page.getByTestId('weather-banner')).toHaveAttribute('data-kind', 'rain');
  await expect(page.getByTestId('weather-state')).toHaveText('Ожидается дождь до 6,4 мм/ч');
  await expect(page.getByTestId('weather-banner')).toContainText('сильнее всего около 18:00');
  // real time: it is not raining yet
  await expect(page.getByTestId('rain-slider')).toHaveValue('0');
  await page.getByTestId('weather-show').click();
  await expect(page.getByTestId('rain-slider')).toHaveValue('6');
  await expect(page.getByTestId('weather-chip')).toBeVisible();
});

test('snowmelt is an estimate in mm/h; kk texts', async ({ page }) => {
  await answer(page, meteo({ t: 4, snowDepth: 0.15 }));
  await openMap(page);
  await expect(page.getByTestId('weather-state')).toHaveText('Таяние снега ≈ 0,5–0,8 мм/ч (оценка)');
  await expect(page.getByTestId('weather-banner')).toContainText('градусо-дней');
  await page.getByTestId('lang-kk').click();
  await expect(page.getByTestId('weather-state')).toHaveText('Қар еруі ≈ 0,5–0,8 мм/сағ (бағалау)');
  await expect(page.getByTestId('weather-to-sim')).toHaveText('Симуляторға');
});

test('raining now: real time runs the model on it; moving the slider leaves for the simulator', async ({ page }) => {
  await answer(page, meteo({ t: 12, rainNow: 1.5 })); // 1.5 mm in 15 min = 6 mm/h
  await openMap(page);
  await expect(page.getByTestId('weather-state')).toHaveText('Идёт дождь 6,0 мм/ч');
  await expect(page.getByTestId('rain-slider')).toHaveValue('6');
  await page.getByTestId('rain-slider').fill('40');
  await expect(page.getByTestId('weather-chip')).toBeVisible();
  await expect(page.getByTestId('rain-slider')).toHaveValue('40');
  await page.getByTestId('weather-chip').click();
  await expect(page.getByTestId('rain-slider')).toHaveValue('6');
});

test('dry', async ({ page }) => {
  await answer(page, meteo({ t: 18 }));
  await openMap(page);
  await expect(page.getByTestId('weather-state')).toHaveText('Сухо: дождя в ближайшие 24 ч нет');
});

test('Open-Meteo fails: no banner, the model works', async ({ page }) => {
  await answer(page, { error: true, reason: 'boom' }, 500);
  await openMap(page);
  await expect(page.getByTestId('total-runoff')).toBeVisible();
  await expect(page.getByTestId('weather-banner')).toHaveCount(0);
  await expect(page.getByTestId('weather-chip')).toHaveCount(0);
});
