/**
 * Live resident marks: `GET {VITE_API_URL}/signals` (backend/app/signals.py). A mark is a ~50 m cell, the
 * photo's verdict, its area and its age; never the photo or who sent it. It lives 10 minutes on the server.
 */
import { PHOTO_API_URL } from '../photo/api';

export const SIGNAL_VERDICTS = ['clean', 'flooded', 'repair', 'ok'] as const;
export type SignalVerdict = (typeof SIGNAL_VERDICTS)[number];

export interface LiveSignal {
  lat: number;
  lon: number;
  verdict: SignalVerdict;
  area: string | null;
  /** Age on the server when the list arrived, seconds. */
  ageS: number;
}

export interface SignalsSnapshot {
  signals: LiveSignal[];
  ttlS: number;
  /** Date.now() when the list arrived: ages grow from here. */
  receivedAt: number;
}

export type SignalsOutcome = { ok: true; snapshot: SignalsSnapshot } | { ok: false; retryAfterS?: number };

/** Server caps: 200 marks, 10 minutes. */
export const MAX_SIGNALS = 200;
export const DEFAULT_TTL_S = 600;
/** Between 30 and 60 s, as the server's rate limit (12 a minute) expects. */
export const SIGNALS_POLL_MS = 45_000;
const FETCH_TIMEOUT_MS = 15_000;

/**
 * Polling needs a backend and is off in builds that must make no extra requests (`VITE_LIVE_DATA=off`:
 * the e2e builds that do not test it).
 */
export const SIGNALS_API_URL: string | null = import.meta.env.VITE_LIVE_DATA === 'off' ? null : PHOTO_API_URL;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseSignal(raw: unknown): LiveSignal | null {
  if (!isObject(raw)) return null;
  const { lat, lon, verdict, area, age_s: age } = raw;
  if (!finite(lat) || !finite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (typeof verdict !== 'string' || !(SIGNAL_VERDICTS as readonly string[]).includes(verdict)) return null;
  if (!finite(age) || age < 0) return null;
  return { lat, lon, verdict: verdict as SignalVerdict, area: typeof area === 'string' && area ? area : null, ageS: age };
}

/** `null` when the body is not a signals list; bad entries are dropped, at most MAX_SIGNALS kept. */
export function parseSignals(raw: unknown, receivedAt: number): SignalsSnapshot | null {
  if (!isObject(raw) || !Array.isArray(raw.signals)) return null;
  const ttlS = finite(raw.ttl_s) && raw.ttl_s > 0 ? raw.ttl_s : DEFAULT_TTL_S;
  const signals = raw.signals
    .map(parseSignal)
    .filter((s): s is LiveSignal => s !== null && s.ageS < ttlS)
    .slice(0, MAX_SIGNALS);
  return { signals, ttlS, receivedAt };
}

/** Age now, seconds: the server's age plus the time since the list arrived. */
export const ageNowS = (s: LiveSignal, receivedAt: number, now: number): number => s.ageS + Math.max(0, now - receivedAt) / 1000;

/** Whole minutes since the check, for "N мин назад" (0 → "только что"). */
export const minutesAgo = (s: LiveSignal, receivedAt: number, now: number): number => Math.floor(ageNowS(s, receivedAt, now) / 60);

/** Marks still alive at `now` (the list may be up to a poll old). */
export function liveAt(snapshot: SignalsSnapshot, now: number): LiveSignal[] {
  return snapshot.signals.filter((s) => ageNowS(s, snapshot.receivedAt, now) < snapshot.ttlS);
}

export async function fetchSignals(apiUrl: string, { signal, fetchImpl = fetch, now = Date.now }: { signal?: AbortSignal; fetchImpl?: typeof fetch; now?: () => number } = {}): Promise<SignalsOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  try {
    const response = await fetchImpl(`${apiUrl}/signals`, { method: 'GET', signal: controller.signal, credentials: 'omit', mode: 'cors', cache: 'no-store' });
    if (!response.ok) {
      const header = response.headers.get('Retry-After');
      const retryAfterS = response.status === 429 && header && /^\d+$/.test(header.trim()) ? Number(header.trim()) : undefined;
      return retryAfterS === undefined ? { ok: false } : { ok: false, retryAfterS };
    }
    const snapshot = parseSignals(await response.json().catch(() => null), now());
    return snapshot ? { ok: true, snapshot } : { ok: false };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

/** One marker on the map: a ~50 m cell, its newest check, and how many more are in the same cell. */
export interface SignalMark {
  key: string;
  at: [number, number];
  verdict: SignalVerdict;
  minutes: number;
  more: number;
}

/** Live marks → one marker per cell (the server snaps them to a grid), newest first. */
export function signalMarks(signals: readonly LiveSignal[], receivedAt: number, now: number): SignalMark[] {
  const cells = new Map<string, SignalMark>();
  const newestFirst = [...signals].sort((a, b) => a.ageS - b.ageS);
  for (const s of newestFirst) {
    const key = `${s.lat.toFixed(6)},${s.lon.toFixed(6)}`;
    const cell = cells.get(key);
    if (cell) cell.more += 1;
    else cells.set(key, { key, at: [s.lon, s.lat], verdict: s.verdict, minutes: minutesAgo(s, receivedAt, now), more: 0 });
  }
  return [...cells.values()];
}
