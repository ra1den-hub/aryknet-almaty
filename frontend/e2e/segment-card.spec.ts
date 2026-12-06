import { expect, test } from '@playwright/test';
import { clickAnySegment, expectPonded, openMap, parseNum, settledTotals, watchConsole } from './helpers';

test.describe('segment card', () => {
  test('click on the map opens the card with all fields; presets and slider drive k_clog', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page);
    await clickAnySegment(page);
    const card = page.getByTestId('segment-card');
    await expect(card).toBeVisible();
    for (const label of ['Ширина лотка', 'Тип', 'C_base', 'C_real', 'Текущий поток', 'k_clog', 'Длина']) {
      await expect(card.getByText(label, { exact: true }).first()).toBeVisible();
    }
    await expect(card.getByTestId('card-load')).toContainText('%');
    await expect(card.getByRole('radio', { name: 'Чистый' })).toBeVisible();
    await expect(card.getByRole('radio', { name: 'Листва 50%' })).toBeVisible();
    await expect(card.getByRole('radio', { name: 'Забит 90%' })).toBeVisible();
    await expect(page.getByTestId('clog-slider')).toBeVisible();

    const before = await settledTotals(page);
    await page.getByTestId('clog-preset-90').click();
    await expect(page.getByTestId('clog-preset-90')).toHaveAttribute('aria-checked', 'true');
    await expect(card).toContainText('0,90');
    await expect(page.getByTestId('clog-slider')).toHaveValue('0.9');
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    const blocked = await settledTotals(page);
    // a narrower aryk never delivers more water to the collector
    expect(blocked.collector).toBeLessThanOrEqual(before.collector + 1);
    expect(blocked.ponded).toBeGreaterThanOrEqual(before.ponded - 1);

    await page.getByTestId('clog-preset-50').click();
    await expect(card).toContainText('0,50');
    await page.getByTestId('clog-preset-0').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);
    const clean = await settledTotals(page);
    expect(clean.ponded).toBe(before.ponded);

    // slider by keyboard and by value
    await page.getByTestId('clog-slider').fill('0.7');
    await expect(card).toContainText('0,70');
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await page.getByTestId('clog-reset').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(0);

    await page.getByTestId('card-close').click();
    await expect(card).toHaveCount(0);
    expect(watch.errors).toEqual([]);
  });

  test('known edge: clean / leaves 50% / blocked 90% change the load and the zones', async ({ page }) => {
    await openMap(page);
    await page.getByTestId('scenario-clog_south_35').click();
    await page.getByTestId('tab-recs').click();
    await page.getByTestId('rec-row-clean').click();
    const card = page.getByTestId('segment-card');
    await expect(card).toContainText('a_n008_n014_R');
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
    await expectPonded(page, 60, 1);
    const loadBlocked = parseNum(await card.getByTestId('card-load').innerText());
    expect(loadBlocked).toBeGreaterThanOrEqual(100);

    await page.getByTestId('clog-preset-0').click();
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
    await expectPonded(page, 0, 0.5);
    await expect.poll(async () => parseNum(await card.getByTestId('card-load').innerText())).toBeLessThan(loadBlocked);

    await page.getByTestId('clog-preset-50').click();
    await expect(card).toContainText('0,50');
    const mid = parseNum(await card.getByTestId('card-load').innerText());
    expect(mid).toBeGreaterThan(0);

    await page.getByTestId('clog-preset-90').click();
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
    await expectPonded(page, 60, 1);

    // slider is the same control, finer
    await page.getByTestId('clog-slider').fill('0.3');
    await expect(card).toContainText('0,30');
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
  });

  test('keyboard: Esc closes the card', async ({ page }) => {
    await openMap(page);
    await page.getByTestId('scenario-clog_south_35').click();
    await page.getByTestId('tab-recs').click();
    await page.getByTestId('rec-row-clean').click();
    await expect(page.getByTestId('segment-card')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('segment-card')).toHaveCount(0);
  });
});
