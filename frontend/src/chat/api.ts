/**
 * Typed client of `POST {VITE_API_URL}/chat` («Спросить ArykNet»). Runs only when the user sends a
 * question: no health probe, no prefetch. The server is stateless: the dialogue and the map
 * scenario go with every question, the answer carries the scenario to show.
 */
import type { Lang } from '../i18n/i18n';
import { retryAfterSeconds } from '../photo/api';

/** Claude usually answers in 5–15 s (a few tool rounds); the server gives up at 60 s. */
export const CHAT_TIMEOUT_MS = 70_000;
/** Server limits (backend/app/schemas.py). */
export const CHAT_MAX_MESSAGES = 20;
export const CHAT_MAX_CHARS = 1000;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatScenario {
  rain_mm_h: number;
  duration_min: number;
  clog: Record<string, number>;
}

export interface ChatAnswer {
  reply: string;
  scenario: ChatScenario;
  scenario_changed: boolean;
  area: string;
}

export type ChatErrorKind =
  | 'unavailable'
  | 'offline'
  | 'timeout'
  | 'rate_limited'
  | 'busy'
  | 'daily_limit'
  | 'ai_failed'
  | 'ai_refused'
  | 'origin'
  | 'bad_request'
  | 'bad_response'
  | 'server';

export type ChatOutcome =
  | { ok: true; answer: ChatAnswer }
  | { ok: false; error: ChatErrorKind; retryAfterS?: number }
  | { ok: false; error: 'aborted' };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function parseAnswer(body: unknown): ChatAnswer | null {
  if (!isObject(body) || typeof body.reply !== 'string' || !body.reply.trim()) return null;
  const s = body.scenario;
  if (!isObject(s) || !isNum(s.rain_mm_h) || !isNum(s.duration_min) || !isObject(s.clog)) return null;
  const clog: Record<string, number> = {};
  for (const [id, k] of Object.entries(s.clog)) {
    if (!isNum(k) || k < 0 || k > 1) return null;
    clog[id] = k;
  }
  return {
    reply: body.reply,
    scenario: { rain_mm_h: s.rain_mm_h, duration_min: s.duration_min, clog },
    scenario_changed: body.scenario_changed === true,
    area: typeof body.area === 'string' ? body.area : '',
  };
}

export function chatErrorFromResponse(status: number, body: unknown): ChatErrorKind {
  const detail = isObject(body) ? body.detail : undefined;
  switch (status) {
    case 403:
      return detail === 'origin_not_allowed' ? 'origin' : 'server';
    case 422:
      return 'bad_request';
    case 429:
      return detail === 'busy' ? 'busy' : detail === 'daily_limit_reached' ? 'daily_limit' : 'rate_limited';
    case 502:
      return detail === 'chat_ai_refused' ? 'ai_refused' : 'ai_failed';
    case 503:
      return 'unavailable';
    case 504:
      return 'ai_failed';
    default:
      return 'server';
  }
}

/**
 * The dialogue as the server takes it: at most CHAT_MAX_MESSAGES, starting with a user message
 * (Claude needs that), the user's own text cut to CHAT_MAX_CHARS.
 */
export function dialogueForServer(messages: readonly ChatMessage[]): ChatMessage[] {
  const tail = messages.slice(-CHAT_MAX_MESSAGES);
  const start = tail.findIndex((m) => m.role === 'user');
  return (start < 0 ? [] : tail.slice(start)).map((m) =>
    m.role === 'user' ? { role: m.role, content: m.content.slice(0, CHAT_MAX_CHARS) } : { role: m.role, content: m.content.slice(0, 2 * CHAT_MAX_CHARS) },
  );
}

export interface AskRequest {
  apiUrl: string;
  messages: readonly ChatMessage[];
  scenario: ChatScenario;
  area: string;
  lang: Lang;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function askArykNet({ apiUrl, messages, scenario, area, lang, signal, timeoutMs = CHAT_TIMEOUT_MS, fetchImpl = fetch }: AskRequest): Promise<ChatOutcome> {
  if (signal?.aborted) return { ok: false, error: 'aborted' };
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  try {
    const response = await fetchImpl(`${apiUrl}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: dialogueForServer(messages), scenario, area, lang }),
      signal: controller.signal,
      credentials: 'omit',
      mode: 'cors',
    });
    const body: unknown = await response.json().catch(() => null);
    if (controller.signal.aborted) return { ok: false, error: timedOut ? 'timeout' : 'aborted' };
    if (!response.ok) {
      const error = chatErrorFromResponse(response.status, body);
      const retryAfterS = response.status === 429 ? retryAfterSeconds(response.headers.get('Retry-After')) : undefined;
      return retryAfterS === undefined ? { ok: false, error } : { ok: false, error, retryAfterS };
    }
    const answer = parseAnswer(body);
    return answer ? { ok: true, answer } : { ok: false, error: 'bad_response' };
  } catch {
    if (timedOut) return { ok: false, error: 'timeout' };
    if (controller.signal.aborted) return { ok: false, error: 'aborted' };
    return { ok: false, error: 'offline' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}
