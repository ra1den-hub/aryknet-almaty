/** Map attribution (BUG-01): after zooming out the block stays <= 300 px and does not cover the legend or any control. */
import { expect, test, type Page } from '@playwright/test';
import { openMap, watchConsole } from './helpers';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function zoomOut(page: Page) {
  const map = page.getByTestId('map');
  const box = (await map.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 6; i += 1) {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(60);
  }
  // let the camera settle: two identical readings of the zoom-dependent scale bar
  const scale = page.locator('.maplibregl-ctrl-scale');
  let prev = '';
  await expect
    .poll(async () => {
      const cur = (await scale.count()) ? await scale.innerText() : '';
      const same = cur === prev;
      prev = cur;
      return same;
    }, { intervals: [200, 200, 300, 300] })
    .toBe(true);
}

for (const width of [375, 1440]) {
  test(`attribution at ${width}px after zooming out: <= 300 px, overlaps neither legend nor buttons`, async ({ page }) => {
    const watch = watchConsole(page);
    await page.setViewportSize({ width, height: width === 375 ? 740 : 900 });
    await openMap(page);
    await zoomOut(page);

    const attrib = page.locator('.map-root .maplibregl-ctrl-attrib');
    await expect(attrib).toBeVisible();
    const ab = (await attrib.boundingBox())!;
    expect(ab.width, 'attribution width').toBeLessThanOrEqual(300);
    expect(ab.x).toBeGreaterThanOrEqual(0);
    expect(ab.x + ab.width).toBeLessThanOrEqual(width);

    // also with the licence text unfolded (where it can be)
    const button = page.locator('.map-root .maplibregl-ctrl-attrib-button');
    const open = await attrib.evaluate((el) => el.classList.contains('maplibregl-compact-show'));
    if (!open) await button.click();
    await expect(attrib).toHaveClass(/maplibregl-compact-show/);
    const ob = (await attrib.boundingBox())!;
    expect(ob.width, 'unfolded attribution width').toBeLessThanOrEqual(300);

    const others = page.locator(
      [
        '[data-testid=legend]',
        '[data-testid=legend-button]',
        '.maplibregl-ctrl-zoom-in',
        '.maplibregl-ctrl-zoom-out',
        '.maplibregl-ctrl-compass',
        '.maplibregl-ctrl-scale',
        '[data-testid=sheet]',
        '[data-testid=photo-open]',
      ].join(','),
    );
    const n = await others.count();
    for (let i = 0; i < n; i += 1) {
      const el = others.nth(i);
      if (!(await el.isVisible())) continue;
      const b = (await el.boundingBox())!;
      const label = await el.evaluate((e) => `${e.tagName}.${e.className} ${e.getAttribute('data-testid') ?? ''}`);
      expect(overlap(ob, b), `attribution ${JSON.stringify(ob)} overlaps ${label} ${JSON.stringify(b)}`).toBe(false);
    }
    expect(watch.errors).toEqual([]);
  });
}
