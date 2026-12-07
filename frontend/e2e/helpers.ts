import { expect, type Page } from '@playwright/test';

/** "5 128" / "0,90" / "60" (NNBSP, NBSP, decimal comma) -> number. */
export function parseNum(text: string): number {
  const m = text.replace(/[\s  ]/g, '').replace(',', '.').match(/-?\d+(?:\.\d+)?/);
  if (!m) throw new Error(`no number in "${text}"`);
  return Number(m[0]);
}

/** The only external host the site may talk to (OpenFreeMap vector tiles). Anything else is a bug. */
export const ALLOWED_EXTERNAL_HOSTS = ['tiles.openfreemap.org'] as const;

export const isAllowedExternal = (url: string): boolean => {
  try {
    return (ALLOWED_EXTERNAL_HOSTS as readonly string[]).includes(new URL(url).hostname);
  } catch {
    return false;
  }
};

export type Basemap = 'local' | 'pending' | 'online';

/** Waits until the basemap has decided (online tiles drawn, or fallback to the local style) and returns the state. */
export async function settledBasemap(page: Page): Promise<Exclude<Basemap, 'pending'>> {
  await expect(page.locator('[data-testid=map]:not([data-basemap=pending])')).toBeAttached({ timeout: 15_000 });
  return (await page.getByTestId('map').getAttribute('data-basemap')) as 'local' | 'online';
}

export interface ConsoleWatch {
  errors: string[];
}

/** Collects console errors, page errors and failed local requests. WebGL driver chatter (software GL) is ignored. */
export function watchConsole(page: Page): ConsoleWatch {
  const errors: string[] = [];
  page.on('console', (m) => {
    // Chrome logs every failed subresource itself ("Failed to load resource: net::ERR_..."); for the allowed tile host
    // that is expected (offline / blocked), for any other URL it stays an error.
    const loc = m.location().url;
    const allowedNoise = /^Failed to load resource/.test(m.text()) && !!loc && isAllowedExternal(loc);
    if (m.type() === 'error' && !allowedNoise) errors.push(`console.error: ${m.text()}`);
    if (m.type() === 'warning' && !/GL Driver Message|GPU stall/.test(m.text())) errors.push(`console.warning: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return { errors };
}

export async function openMap(page: Page, path = '/map'): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId('map')).toBeVisible();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  // panels are hidden until the first map frame; the app marks the map root when it is ready
  await expect(page.locator('[data-testid=map][data-ready=true]')).toBeAttached();
  // desktop: the totals tiles are in the side panel; mobile: the sheet peek with the jury button
  await expect(page.getByTestId('total-runoff').or(page.getByTestId('peek-summary'))).toBeVisible();
}

export async function totals(page: Page): Promise<{ runoff: number; collector: number; ponded: number }> {
  const read = async (id: string) => parseNum(await page.getByTestId(id).locator('.tile__num').innerText());
  return { runoff: await read('total-runoff'), collector: await read('total-collector'), ponded: await read('total-ponded') };
}

/** Tiles count up for ~0.9 s: wait until the three values stop changing, then return them. */
export async function settledTotals(page: Page): Promise<{ runoff: number; collector: number; ponded: number }> {
  let prev = '';
  let result = await totals(page);
  await expect
    .poll(async () => {
      result = await totals(page);
      const cur = JSON.stringify(result);
      const stable = cur === prev;
      prev = cur;
      return stable;
    }, { intervals: [250, 250, 250, 300, 300, 500] })
    .toBe(true);
  return result;
}

/** Waits until the totals show `ponded` (±tol) and returns the settled numbers. */
export async function expectPonded(page: Page, ponded: number, tol = 1): Promise<void> {
  await expect.poll(async () => Math.abs((await totals(page)).ponded - ponded), { intervals: [200, 300, 500] }).toBeLessThanOrEqual(tol);
}

export async function zonesCount(page: Page): Promise<number> {
  const text = await page.getByTestId('tab-zones').innerText();
  return parseNum(text.replace(/^\D+/, ''));
}

/**
 * Finds a pixel over an aryk on the WebGL canvas without knowing the camera: synthetic mousemoves
 * until the hit layer sets `cursor: pointer`, then a real click. Returns the click point.
 */
export async function clickAnySegment(page: Page): Promise<{ x: number; y: number }> {
  const hit = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.maplibregl-canvas');
    if (!canvas) return null;
    const r = canvas.getBoundingClientRect();
    const step = 8;
    for (let y = Math.max(r.top + 70, 70); y < r.bottom - 20; y += step) {
      for (let x = r.left + 20; x < r.right - 20; x += step) {
        const top = document.elementFromPoint(x, y);
        if (!top || !(top === canvas || top.classList.contains('map-particles') || top.classList.contains('maplibregl-canvas-container'))) continue;
        canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true }));
        if (canvas.style.cursor === 'pointer') return { x, y };
      }
    }
    return null;
  });
  if (!hit) throw new Error('no aryk found under the cursor');
  await page.mouse.click(hit.x, hit.y);
  return hit;
}
