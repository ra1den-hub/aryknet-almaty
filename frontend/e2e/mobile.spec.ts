import { expect, test } from '@playwright/test';
import { openMap, watchConsole } from './helpers';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('mobile 390x844: bottom sheet, tabs, no horizontal scroll, key flow works', async ({ page }) => {
  const watch = watchConsole(page);
  await openMap(page);

  // no desktop side panel; sheet starts as a peek with the jury button and a summary
  await expect(page.getByTestId('sheet')).toHaveAttribute('data-snap', 'peek');
  await expect(page.getByTestId('jury-button')).toBeVisible();
  await expect(page.getByTestId('peek-summary')).toContainText('зон');
  await expect(page.locator('aside.panel')).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // handle expands the sheet; tabs switch the content
  await page.getByTestId('sheet-handle').click();
  await expect(page.getByTestId('sheet')).toHaveAttribute('data-snap', 'half');
  await expect(page.getByTestId('sheet-tab-rain')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('rain-preset-60').click();
  await page.getByTestId('sheet-tab-totals').click();
  await expect(page.getByTestId('total-ponded')).toBeVisible();
  await expect(page.getByTestId('zone-row')).toHaveCount(3);
  await expect(page.getByTestId('disclaimer')).toBeVisible();
  await expect(page.getByTestId('peek-summary')).toContainText('зон 3');

  // clog scenario -> advice tab with "Почистить" -> segment tab with the card
  await page.getByTestId('sheet-tab-rain').click();
  await page.getByTestId('scenario-clog_south_35').click();
  await page.getByTestId('sheet-tab-advice').click();
  await page.getByTestId('rec-row-clean').click();
  await expect(page.getByTestId('sheet-tab-segment')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('segment-card')).toContainText('a_n008_n014_R');
  await page.getByTestId('clog-preset-0').click();
  await expect(page.getByTestId('peek-summary')).toContainText('зон 0');

  // the photo entry and the chat entry live in the advice tab
  await page.getByTestId('sheet-tab-advice').click();
  await expect(page.getByTestId('photo-open-row')).toBeVisible();
  await expect(page.getByTestId('photo-open-row')).toBeEnabled();
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await expect(page.getByTestId('chat-button')).toBeVisible();

  // legend popover
  await page.getByTestId('legend-button').click();
  await expect(page.getByRole('dialog', { name: 'Легенда' })).toBeVisible();

  // handle cycles back to peek
  await page.getByTestId('sheet-handle').click();
  await page.getByTestId('sheet-handle').click();
  await expect(page.getByTestId('sheet')).toHaveAttribute('data-snap', 'peek');
  expect(watch.errors).toEqual([]);
});

test('mobile: touch targets of primary controls are >= 44 px', async ({ page }) => {
  await openMap(page);
  await page.getByTestId('sheet-handle').click();
  const ids = ['jury-button', 'sheet-handle', 'sheet-tab-rain', 'sheet-tab-totals', 'sheet-tab-advice', 'sheet-tab-segment', 'rain-preset-10', 'rain-preset-35', 'rain-preset-60', 'legend-button'];
  const small: string[] = [];
  for (const id of ids) {
    const box = await page.getByTestId(id).boundingBox();
    if (!box) continue;
    if (box.height < 44 || box.width < 44) small.push(`${id}: ${Math.round(box.width)}x${Math.round(box.height)}`);
  }
  expect(small, 'targets below 44px').toEqual([]);
});

test('mobile: jury scenario runs from the peek and the caption stays on screen', async ({ page }) => {
  await openMap(page);
  await page.getByTestId('jury-button').click();
  const caption = page.getByTestId('jury-caption');
  await expect(caption).toBeVisible();
  const box = await caption.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  await page.getByTestId('jury-exit').click();
  await expect(caption).toHaveCount(0);
});
