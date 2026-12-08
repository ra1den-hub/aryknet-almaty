/** architecture.md §12: the jury path by hand, with the numbers fixed in §6.4 / model_card. */
import { expect, test } from '@playwright/test';
import { expectPonded, openMap, settledTotals, watchConsole, zonesCount } from './helpers';

const CLOGGED_EDGE = 'a_n008_n014_R';

test('jury path: 10 -> 35 -> clog -> zone -> "Почистить" -> 60 -> photo button and chat panel', async ({ page }) => {
  const watch = watchConsole(page);
  await openMap(page);

  // 10 mm/h: clean network, no zones
  await page.getByTestId('rain-preset-10').click();
  await expect(page.getByTestId('rain-preset-10')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
  await expect(page.getByText('При таком ливне подтоплений нет')).toBeVisible();
  await expectPonded(page, 0, 0.5);

  // 35 mm/h: still none
  await page.getByTestId('rain-preset-35').click();
  await expect(page.getByTestId('rain-slider')).toHaveValue('35');
  await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(0\)/);
  await expectPonded(page, 0, 0.5);
  await expect(page.getByTestId('zone-marker')).toHaveCount(0);

  // clog upstream: one zone, 60 m3, an orange-road flow appears, marker with volume on the map
  await page.getByTestId('scenario-clog_south_35').click();
  await expect(page.getByTestId('scenario-clog_south_35')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
  await expectPonded(page, 60, 1);
  await expect(page.getByTestId('clog-marker')).toHaveCount(1);
  await expect(page.getByTestId('zone-marker')).toHaveCount(1);
  await expect(page.getByTestId('zone-marker')).toContainText('60');

  // click the zone in the list: it becomes the active row
  const row = page.getByTestId('zone-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('60');
  await row.click();
  await expect(row).toHaveClass(/is-active/);

  // recommendations: "Почистить" pointing at the clogged edge
  await page.getByTestId('tab-recs').click();
  await expect(page.getByTestId('tab-recs')).toHaveText(/Рекомендации \(1\)/);
  const rec = page.getByTestId('rec-row-clean');
  await expect(rec).toBeVisible();
  await expect(rec).toContainText('Почистить');
  await expect(page.getByTestId('rec-row-rebuild')).toHaveCount(0);
  await rec.click();
  await expect(rec).toHaveClass(/is-active/);
  const card = page.getByTestId('segment-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText(CLOGGED_EDGE);
  await expect(card).toContainText('0,90');
  await expect(page.getByTestId('card-status')).toContainText('Перегруз');

  // 60 mm/h on a clean network: 3 zones, ~2231 m3, only "Перестроить"
  await page.getByTestId('scenario-reset').click();
  await page.getByTestId('rain-preset-60').click();
  await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(3\)/);
  await expectPonded(page, 2231, 2);
  await page.getByTestId('tab-recs').click();
  await expect(page.getByTestId('rec-row-clean')).toHaveCount(0);
  expect(await page.getByTestId('rec-row-rebuild').count()).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('rec-row-rebuild').first()).toContainText('Перестроить');
  expect(await zonesCount(page)).toBe(3);

  // photo check: a real button that opens the panel
  const photo = page.getByTestId('photo-open');
  await expect(photo).toBeVisible();
  await expect(photo).toBeEnabled();
  await expect(photo).not.toHaveAttribute('aria-disabled', 'true');
  await expect(photo).not.toContainText(/скоро/i);
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await photo.click();
  await expect(page.getByTestId('photo-panel')).toBeVisible();
  await expect(page.getByTestId('photo-file')).toHaveCount(1); // the panel brings its own file inputs (gallery, camera)
  expect(await page.locator('input[type=file]').count()).toBeGreaterThan(0);
  await page.getByTestId('photo-close').click();
  await expect(page.getByTestId('photo-panel')).toHaveCount(0);
  await expect(page.locator('input[type=file]')).toHaveCount(0);

  // «Спросить ArykNet»: a real button; this build has no server, so the panel says so and sends nothing
  const chatWrites: string[] = [];
  page.on('request', (r) => r.method() !== 'GET' && chatWrites.push(r.url()));
  const chat = page.getByTestId('chat-button');
  await expect(chat).toBeVisible();
  await expect(chat).not.toContainText(/скоро/i);
  await chat.click();
  await expect(chat).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('chat-panel')).toBeVisible();
  await expect(page.getByTestId('chat-offline')).toBeVisible();
  await expect(page.getByTestId('chat-input')).toHaveCount(0);
  await chat.click();
  await expect(page.getByTestId('chat-panel')).toHaveCount(0);
  expect(chatWrites, 'without a server the chat must not send anything').toEqual([]);

  // opening the photo panel again (no server in this build) sends nothing
  const writes: string[] = [];
  page.on('request', (r) => r.method() !== 'GET' && writes.push(`${r.method()} ${r.url()}`));
  await photo.click();
  await expect(page.getByTestId('photo-panel')).toBeVisible();
  await expect(page.locator('.toasts')).not.toContainText('этапе 2');
  await page.waitForLoadState('networkidle');
  expect(writes, 'opening the photo panel must send nothing').toEqual([]);

  expect(watch.errors).toEqual([]);
});

test('jury button: the scripted scenario starts, shows steps and can be stopped', async ({ page }) => {
  const watch = watchConsole(page);
  await openMap(page);
  await page.getByTestId('jury-button').click();
  const caption = page.getByTestId('jury-caption');
  await expect(caption).toBeVisible();
  await expect(caption).toContainText(/1\s*\/\s*8/);
  await expect(caption).toContainText('35 мм/ч');
  // inputs are locked while the scenario runs
  await expect(page.getByTestId('rain-preset-10')).toBeDisabled();
  // skip to the "zone" step: 60 m3 is announced
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await expect(caption).toContainText(/6\s*\/\s*8/);
  await expect(caption).toContainText('60 м³');
  await expectPonded(page, 60, 1);
  await page.keyboard.press('Escape');
  await expect(caption).toHaveCount(0);
  await expect(page.getByTestId('rain-preset-10')).toBeEnabled();
  expect(watch.errors).toEqual([]);
});

test('totals at 35 mm/h clean network are stable and balanced on load', async ({ page }) => {
  await openMap(page);
  const t = await settledTotals(page);
  expect(t.ponded).toBe(0);
  expect(Math.abs(t.runoff - t.collector - t.ponded)).toBeLessThanOrEqual(1);
});
