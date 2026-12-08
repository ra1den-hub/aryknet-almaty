import { expect, test } from '@playwright/test';
import { openMap, watchConsole } from './helpers';

test('kk: switch language, strings and street names change, choice persists, no ru leftovers in key blocks', async ({ page }) => {
  const watch = watchConsole(page);
  await openMap(page);
  await expect(page.getByTestId('jury-button')).toContainText('Сценарий для жюри');

  await page.getByTestId('lang-kk').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'kk');
  await expect(page).toHaveTitle(/ArykNet/);
  await expect(page.getByTestId('lang-kk')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('jury-button')).toContainText('Қазылар алқасына арналған сценарий');
  await expect(page.getByRole('heading', { name: 'Нөсер' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Қорытынды' })).toBeVisible();
  await expect(page.getByText('Мұндай нөсерде су басу жоқ')).toBeVisible();
  await expect(page.getByTestId('chat-button')).toContainText('ArykNet-тен сұрау');
  await expect(page.getByTestId('disclaimer')).toContainText('Модель жеңілдетілген');
  await expect(page.getByTestId('legend')).toContainText('Шартты белгілер');

  // dynamic content in kk
  await page.getByTestId('scenario-clog_south_35').click();
  await expect(page.getByTestId('scenario-clog_south_35')).toContainText('Еңіс жоғарысындағы бітелу');
  await page.getByTestId('tab-recs').click();
  await expect(page.getByTestId('rec-row-clean')).toContainText('Тазалау');
  await page.getByTestId('rec-row-clean').click();
  await expect(page.getByTestId('segment-card')).toContainText('Бітелген 90%');
  const body = await page.getByTestId('segment-card').innerText();
  expect(body).not.toMatch(/Чистый|Забит|Листва/);

  // persists across reload
  await page.reload();
  await expect(page.getByTestId('jury-button')).toContainText('Қазылар алқасына арналған сценарий');
  await page.getByTestId('lang-ru').click();
  await expect(page.getByTestId('jury-button')).toContainText('Сценарий для жюри');
  expect(watch.errors).toEqual([]);
});

test('kk: jury caption is translated', async ({ page }) => {
  await openMap(page);
  await page.getByTestId('lang-kk').click();
  await page.getByTestId('jury-button').click();
  const caption = page.getByTestId('jury-caption');
  await expect(caption).toBeVisible();
  const text = await caption.locator('.caption__text').innerText();
  expect(text).not.toMatch(/Сильный ливень/);
  expect(text.length).toBeGreaterThan(10);
  await page.keyboard.press('Escape');
});
