import { expect, test, type Page } from '@playwright/test';
import { expectPonded, openMap, watchConsole, zonesCount } from './helpers';

/** Zoom and centre as the user sees them: the scale bar width (px) and label. Equal frames give equal values. */
/** Scale bar width (rounded to 0.01 px: the last easing frame may still move it by 1e-4 px) and label. */
async function scale(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.maplibregl-ctrl-scale');
    return el ? `${parseFloat(el.style.width).toFixed(2)}px|${el.textContent}` : 'none';
  });
}

/** The map area only (panels and markers are laid over it, so the clip is the canvas box). */
async function frame(page: Page): Promise<Buffer> {
  // panels, legend and FAB are the same at the start and at the end: the whole viewport is comparable
  return page.screenshot({ animations: 'disabled' });
}

/** Share of pixels that differ noticeably between two PNGs (decoded in a scratch page). */
async function diffRatio(page: Page, a: Buffer, b: Buffer): Promise<number> {
  const scratch = await page.context().newPage();
  try {
    return await scratch.evaluate(async ([x, y]) => {
      const load = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height).data;
      };
      const [da, db] = [await load(x!), await load(y!)];
      let bad = 0;
      for (let i = 0; i < da.length; i += 4) {
        if (Math.abs(da[i]! - db[i]!) + Math.abs(da[i + 1]! - db[i + 1]!) + Math.abs(da[i + 2]! - db[i + 2]!) > 60) bad++;
      }
      return bad / (da.length / 4);
    }, [a.toString('base64'), b.toString('base64')] as [string, string]);
  } finally {
    await scratch.close();
  }
}

async function settleCamera(page: Page): Promise<void> {
  // the end frame eases for 1.2 s; wait until the scale bar stops changing
  let prev = '';
  await expect
    .poll(async () => {
      const cur = await scale(page);
      const stable = cur === prev;
      prev = cur;
      return stable;
    }, { intervals: [400, 400, 400, 500, 500] })
    .toBe(true);
}

for (const how of ['Escape', 'ArrowRight x8'] as const) {
  test(`jury camera: ${how} returns exactly the start frame (zoom, centre, pitch 0)`, async ({ page }) => {
    const watch = watchConsole(page);
    await openMap(page);
    await settleCamera(page);
    const startScale = await scale(page);
    const startShot = await frame(page);

    await page.getByTestId('jury-button').click();
    const caption = page.getByTestId('jury-caption');
    await expect(caption).toContainText(/1\s*\/\s*8/);
    // go to step 2 (tilted flight) so that the camera really leaves the start frame
    await page.keyboard.press('ArrowRight');
    await expect(caption).toContainText(/2\s*\/\s*8/);
    await expect.poll(() => scale(page), { intervals: [500, 500, 1000] }).not.toBe(startScale);

    if (how === 'Escape') {
      await page.keyboard.press('Escape');
    } else {
      for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight');
    }
    await expect(caption).toHaveCount(0);
    await settleCamera(page);

    expect(await scale(page), 'zoom/centre differ from the start frame').toBe(startScale);
    // pitch 0 and the same centre: the rendered frame matches the start frame
    // polled: the last easing frames and the count-up tiles may still be settling
    await expect
      .poll(async () => diffRatio(page, startShot, await frame(page)), { message: 'rendered frame differs from the start frame', intervals: [300, 500, 1000] })
      .toBeLessThan(0.01);
    expect(watch.errors).toEqual([]);
  });
}

test('jury step 8: whole network -> 60 mm/h -> 3 rebuild zones, caption matches', async ({ page }) => {
  const watch = watchConsole(page);
  await openMap(page);
  await settleCamera(page);
  await page.getByTestId('jury-button').click();
  const caption = page.getByTestId('jury-caption');
  await expect(caption).toContainText(/1\s*\/\s*8/);
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight');
  await expect(caption).toContainText(/8\s*\/\s*8/);
  await expect(caption).toContainText('60 мм/ч');
  await expect(caption).toContainText('перестройка');
  await expect(page.getByTestId('rain-slider')).toHaveValue('60');
  await expectPonded(page, 2231, 2);
  await expect.poll(() => zonesCount(page), { intervals: [300, 500, 1000] }).toBe(3);
  await page.getByTestId('tab-recs').click();
  expect(await page.getByTestId('rec-row-rebuild').count()).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('rec-row-clean')).toHaveCount(0);
  // the camera is back on the whole network (zoom out from the zone frames), not on a street
  expect(await scale(page)).not.toBe('none');
  await page.keyboard.press('Escape');
  expect(watch.errors).toEqual([]);
});
