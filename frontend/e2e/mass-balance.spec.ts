/** Mass conservation as the user sees it: total runoff = to collector + ponded (each tile is rounded, so |diff| <= 1). */
import { expect, test } from '@playwright/test';
import { openMap, settledTotals } from './helpers';

const RAINS = [10, 35, 60];
const DURATIONS = ['5', '30', '60', '120'];

test('runoff = collector + ponded for every preset, duration and clog scenario', async ({ page }) => {
  await openMap(page);
  const rows: string[] = [];
  const check = async (label: string) => {
    const t = await settledTotals(page);
    const diff = t.runoff - t.collector - t.ponded;
    rows.push(`${label}: runoff=${t.runoff} collector=${t.collector} ponded=${t.ponded} diff=${diff}`);
    expect(Math.abs(diff), label).toBeLessThanOrEqual(1);
    expect(t.collector, label).toBeLessThanOrEqual(t.runoff + 1);
    expect(t.ponded, label).toBeGreaterThanOrEqual(0);
  };

  for (const rain of RAINS) {
    for (const d of DURATIONS) {
      await page.getByTestId(`rain-preset-${rain}`).click();
      await page.getByTestId('duration-slider').fill(d);
      await check(`clean ${rain} mm/h x ${d} min`);
    }
  }
  await page.getByTestId('duration-slider').fill('30');
  for (const rain of RAINS) {
    await page.getByTestId(`rain-preset-${rain}`).click();
    await page.getByTestId('scenario-clog_south_35').click();
    await page.getByTestId(`rain-preset-${rain}`).click();
    await check(`clog ${rain} mm/h`);
    await page.getByTestId('scenario-reset').click();
  }
  // free slider values
  for (const rain of ['0', '1', '17', '80']) {
    await page.getByTestId('rain-slider').fill(rain);
    await check(`slider ${rain}`);
  }
  test.info().annotations.push({ type: 'balance', description: rows.join('\n') });
});

test('rain slider 0 mm/h: no water, no zones, no NaN', async ({ page }) => {
  await openMap(page);
  await page.getByTestId('rain-slider').fill('0');
  await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
  const t = await settledTotals(page);
  expect(t).toEqual({ runoff: 0, collector: 0, ponded: 0 });
  await expect(page.locator('body')).not.toContainText('NaN');
  await expect(page.locator('body')).not.toContainText('Infinity');
});
