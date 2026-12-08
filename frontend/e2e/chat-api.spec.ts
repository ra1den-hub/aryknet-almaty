/**
 * «Спросить ArykNet» with a backend address built in (project `api`). /chat is answered by `page.route`:
 * no backend, no Claude key. The answer's scenario must reach the map (the TS engine recomputes it).
 */
import { expect, test } from '@playwright/test';
import { MOCK_API_URL } from '../playwright.config';
import { expectPonded, openMap, watchConsole } from './helpers';

const API = `${MOCK_API_URL}/chat`;
const EDGE = 'a_n008_n014_R';
const answer = (clog: Record<string, number>, over: Record<string, unknown> = {}) => ({
  reply: 'Ниже по склону появится зона подтопления около 60 м³. Рекомендация — почистить этот арык.',
  scenario: { rain_mm_h: 35, duration_min: 30, clog },
  scenario_changed: Object.keys(clog).length > 0,
  area: 'pilot',
  tools_used: ['find_aryks', 'set_clog', 'run_simulation'],
  model: 'claude-opus-5-5',
  source: 'ai',
  ...over,
});

test('a question changes the map; "put it back" restores it', async ({ page }) => {
  const watch = watchConsole(page);
  const bodies: unknown[] = [];
  await page.route(API, (r) => {
    bodies.push(r.request().postDataJSON());
    return r.fulfill({ json: answer({ [EDGE]: 0.9 }) });
  });
  await openMap(page);
  await page.getByTestId('rain-preset-35').click();
  await expectPonded(page, 0);
  await page.getByTestId('chat-button').click();
  await expect(page.getByTestId('chat-panel')).toBeVisible();
  await page.getByTestId('chat-suggestion').first().click();
  await expect(page.getByTestId('chat-msg-assistant')).toContainText('почистить');
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ area: 'pilot', lang: 'ru', scenario: { rain_mm_h: 35, duration_min: 30, clog: {} } });
  expect((bodies[0] as { messages: unknown[] }).messages).toEqual([{ role: 'user', content: expect.stringContaining('Назарбаева') }]);
  await expectPonded(page, 60, 2);
  await expect(page.getByTestId('chat-msg-assistant')).toContainText('Сценарий на карте обновлён');

  await page.getByTestId('chat-undo').click();
  await expectPonded(page, 0);
  await expect(page.getByTestId('chat-undo')).toHaveCount(0);

  // the follow-up carries the whole dialogue and the scenario now on the map
  await page.route(API, (r) => {
    bodies.push(r.request().postDataJSON());
    return r.fulfill({ json: answer({}, { reply: 'Сейчас подтоплений нет.' }) });
  });
  await page.getByTestId('chat-input').fill('А сейчас?');
  await page.getByTestId('chat-input').press('Enter');
  await expect(page.getByTestId('chat-msg-assistant').nth(1)).toHaveText('Сейчас подтоплений нет.');
  const second = bodies[1] as { messages: { role: string }[]; scenario: { clog: object } };
  expect(second.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  expect(second.scenario.clog).toEqual({});
  expect(watch.errors).toEqual([]);
});

test('server errors keep the question for another try', async ({ page }) => {
  await page.route(API, (r) => r.fulfill({ status: 429, json: { detail: 'daily_limit_reached' }, headers: { 'Retry-After': '100' } }));
  await openMap(page);
  await page.getByTestId('chat-button').click();
  await page.getByTestId('chat-input').fill('Что будет при 80 мм/ч?');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('chat-error')).toContainText('Лимит');
  await expect(page.getByTestId('chat-input')).toHaveValue('Что будет при 80 мм/ч?');
  await expect(page.getByTestId('chat-msg-user')).toHaveCount(0);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true });

  test('the chat opens full screen from the advice tab', async ({ page }) => {
    await page.route(API, (r) => r.fulfill({ json: answer({ [EDGE]: 0.9 }) }));
    await openMap(page);
    await page.getByTestId('sheet-handle').click();
    await page.getByTestId('sheet-tab-advice').click();
    await page.getByTestId('chat-button').click();
    const panel = page.getByTestId('chat-panel');
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(370);
    await page.getByTestId('chat-suggestion').first().click();
    await expect(page.getByTestId('chat-msg-assistant')).toBeVisible();
    await page.getByRole('button', { name: 'Закрыть чат' }).click();
    await expect(panel).toHaveCount(0);
  });
});
