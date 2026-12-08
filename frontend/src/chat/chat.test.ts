import { describe, expect, it, vi } from 'vitest';
import { askArykNet, chatErrorFromResponse, dialogueForServer, parseAnswer, CHAT_MAX_CHARS, CHAT_MAX_MESSAGES, type ChatMessage } from './api';

const SCENARIO = { rain_mm_h: 35, duration_min: 30, clog: {} };
const ANSWER = { reply: 'Ответ.', scenario: { rain_mm_h: 35, duration_min: 30, clog: { a_n008_n014_R: 0.9 } }, scenario_changed: true, area: 'pilot' };

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('parseAnswer', () => {
  it('accepts the server answer', () => {
    expect(parseAnswer({ ...ANSWER, tools_used: [], model: 'm', source: 'ai' })).toEqual(ANSWER);
  });
  it.each([
    null,
    { ...ANSWER, reply: '' },
    { ...ANSWER, scenario: { ...ANSWER.scenario, rain_mm_h: 'x' } },
    { ...ANSWER, scenario: { ...ANSWER.scenario, clog: { a: 2 } } },
  ])('rejects %j', (body) => expect(parseAnswer(body)).toBeNull());
});

describe('chatErrorFromResponse', () => {
  it.each([
    [503, { detail: 'chat_ai_unavailable' }, 'unavailable'],
    [429, { detail: 'daily_limit_reached' }, 'daily_limit'],
    [429, { detail: 'busy' }, 'busy'],
    [429, { detail: 'rate_limited' }, 'rate_limited'],
    [502, { detail: 'chat_ai_refused' }, 'ai_refused'],
    [502, { detail: 'chat_ai_upstream_error' }, 'ai_failed'],
    [403, { detail: 'origin_not_allowed' }, 'origin'],
    [422, { detail: [] }, 'bad_request'],
    [500, null, 'server'],
  ])('%i %j -> %s', (status, body, kind) => expect(chatErrorFromResponse(status, body)).toBe(kind));
});

describe('dialogueForServer', () => {
  it('keeps the last messages, starts with the user and cuts long questions', () => {
    const many: ChatMessage[] = Array.from({ length: CHAT_MAX_MESSAGES + 3 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` }));
    const out = dialogueForServer(many);
    expect(out.length).toBeLessThanOrEqual(CHAT_MAX_MESSAGES);
    expect(out[0]?.role).toBe('user');
    expect(dialogueForServer([{ role: 'user', content: 'x'.repeat(CHAT_MAX_CHARS + 50) }])[0]?.content).toHaveLength(CHAT_MAX_CHARS);
  });
});

describe('askArykNet', () => {
  const base = { apiUrl: 'https://api.example', messages: [{ role: 'user' as const, content: 'Вопрос' }], scenario: SCENARIO, area: 'pilot', lang: 'ru' as const };

  it('posts the dialogue and the scenario as JSON', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(200, ANSWER));
    const out = await askArykNet({ ...base, fetchImpl });
    expect(out).toEqual({ ok: true, answer: ANSWER });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.example/chat');
    expect(init.credentials).toBe('omit');
    expect(JSON.parse(init.body)).toEqual({ messages: base.messages, scenario: SCENARIO, area: 'pilot', lang: 'ru' });
  });

  it('maps errors and Retry-After', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(429, { detail: 'rate_limited' }, { 'Retry-After': '30' }));
    expect(await askArykNet({ ...base, fetchImpl })).toEqual({ ok: false, error: 'rate_limited', retryAfterS: 30 });
  });

  it('is offline when fetch rejects, and times out', async () => {
    expect(await askArykNet({ ...base, fetchImpl: vi.fn().mockRejectedValue(new TypeError('x')) })).toEqual({ ok: false, error: 'offline' });
    const hang = vi.fn((_: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('abort')))));
    expect(await askArykNet({ ...base, timeoutMs: 5, fetchImpl: hang as unknown as typeof fetch })).toEqual({ ok: false, error: 'timeout' });
  });

  it('a bad answer is bad_response', async () => {
    expect(await askArykNet({ ...base, fetchImpl: vi.fn().mockResolvedValue(jsonResponse(200, { reply: 1 })) })).toEqual({ ok: false, error: 'bad_response' });
  });
});
