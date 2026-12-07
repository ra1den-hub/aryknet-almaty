/**
 * Photo check on the build without a backend address (the static Netlify site): manual estimate, zero requests.
 * Based on Rin's draft; Almaly added.
 */
import { expect, test, type Page } from '@playwright/test';
import { expectPonded, openMap, watchConsole } from './helpers';

const PHOTO = '../data/photos/p03.jpg';
const PILOT = { latitude: 43.2456, longitude: 76.94801 };
const ALMALY = { latitude: 43.253827, longitude: 76.88697 };

async function fill(page: Page) {
  await page.getByTestId('photo-open').click();
  await expect(page.getByTestId('photo-panel')).toBeVisible();
  await page.getByTestId('photo-file').setInputFiles(PHOTO);
  await expect(page.getByTestId('photo-preview')).toBeVisible();
  await page.getByTestId('photo-place-geo').click();
  await expect(page.getByTestId('photo-point')).toBeVisible();
}

test.describe('build without VITE_API_URL', () => {
  test.use({ geolocation: PILOT, permissions: ['geolocation'] });

  test('closed panel has no file input; the button opens it; Esc/close removes it again', async ({ page }) => {
    await openMap(page);
    await expect(page.getByTestId('photo-open')).toBeEnabled();
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    await page.getByTestId('photo-open').click();
    await expect(page.getByTestId('photo-panel')).toBeVisible();
    await expect(page.getByTestId('photo-file')).toHaveCount(1); // the panel brings its own file inputs (gallery, camera)
    expect(await page.locator('input[type=file]').count()).toBeGreaterThan(0);
    await page.getByTestId('photo-close').click();
    await expect(page.getByTestId('photo-panel')).toHaveCount(0);
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    await expect(page.getByTestId('photo-open')).toBeFocused();
  });

  test('pilot: no consent, no request; manual estimate with the "after the server" note applies', async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page);
    await page.waitForLoadState('networkidle');
    const posts: string[] = [];
    page.on('request', (r) => r.method() !== 'GET' && posts.push(r.url()));
    await fill(page);
    await expect(page.getByTestId('photo-submit')).toHaveCount(0);
    await expect(page.getByTestId('photo-no-server')).toContainText('после подключения сервера');
    await page.getByTestId('photo-manual-50').click();
    await page.getByTestId('photo-apply').click();
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    expect(posts).toEqual([]);
    expect(watch.errors).toEqual([]);
  });

  test('a point in Almaly picked while the pilot is open: manual estimate offers to open Almaly and applies there', async ({ page, context }) => {
    await context.setGeolocation(ALMALY);
    await openMap(page);
    await fill(page);
    await page.getByTestId('photo-manual-90').click();
    await expect(page.getByTestId('photo-other')).toBeVisible();
    await page.getByTestId('photo-apply-elsewhere').click();
    await expect(page).toHaveURL(/area=almaly/);
    await expect(page.getByTestId('clog-marker')).toHaveCount(1);
    await expect(page.getByTestId('tab-zones')).toHaveText(/Зоны \(1\)/);
    await expectPonded(page, 49, 1);
  });

  test('client checks: type and size', async ({ page }) => {
    await openMap(page);
    await page.getByTestId('photo-open').click();
    await page.getByTestId('photo-file').setInputFiles({ name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
    await expect(page.getByTestId('photo-file-error')).toContainText('JPEG');
    await page.getByTestId('photo-file').setInputFiles({ name: 'big.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(8 * 1024 * 1024 + 1) });
    await expect(page.getByTestId('photo-file-error')).toContainText('8 МБ');
  });
});
