/**
 * Typed client of `POST {VITE_API_URL}/analyze-photo`. The only network call of the photo check:
 * it runs on "Проверить" and nowhere else (no health probe, no prefetch).
 */
import type { LonLat } from '../engine/types';
import type { Lang } from '../i18n/i18n';
import { parseAnalysis, type PhotoAnalysis } from './contract';
import { uploadName } from './file';

const DEV_API_URL = 'http://localhost:8000';
/** The AI usually answers within ~15 s; past this the request is given up. */
export const ANALYZE_TIMEOUT_MS = 45_000;

/**
 * Backend address: `VITE_API_URL`, or the local backend in dev. A production build without it
 * (the static Netlify site) has no backend: `null`, and the panel offers the manual estimate.
 */
export function resolveApiUrl(envUrl: string | undefined, devDefault: string | null): string | null {
  const url = envUrl?.trim();
  return url ? url.replace(/\/+$/, '') : devDefault;
}

// `import.meta.env.DEV` is a build-time constant: the dev address is not in a production bundle.
export const PHOTO_API_URL = resolveApiUrl(import.meta.env.VITE_API_URL, import.meta.env.DEV ? DEV_API_URL : null);

export type PhotoErrorKind =
  | 'too_large'
  | 'unsupported'
  | 'consent'
  | 'bad_coords'
  | 'bad_request'
  | 'origin'
  | 'rate_limited'
  | 'busy'
  | 'daily_limit'
  | 'ai_failed'
  | 'ai_refused'
  | 'unavailable'
  | 'offline'
  | 'timeout'
  | 'upload_timeout'
  | 'bad_response'
  | 'server';

export interface PhotoError {
  ok: false;
  error: PhotoErrorKind;
  status?: number;
  /** From `Retry-After` (429), seconds. */
  retryAfterS?: number;
}

export type AnalyzeOutcome = { ok: true; analysis: PhotoAnalysis } | PhotoError | { ok: false; error: 'aborted' };

/** Errors after which the AI is not coming back in this session: the manual estimate is offered. */
export const MANUAL_FALLBACK: ReadonlySet<PhotoErrorKind> = new Set(['unavailable', 'offline']);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** FastAPI validation errors: `detail: [{ loc: ['body', 'lat'], ... }]` → the fields named. */
function invalidFields(detail: unknown): Set<string> {
  const fields = new Set<string>();
  if (!Array.isArray(detail)) return fields;
  for (const item of detail) {
    const loc = isObject(item) && Array.isArray(item.loc) ? item.loc : [];
    for (const part of loc) if (typeof part === 'string') fields.add(part);
  }
  return fields;
}

/**
 * Status + `detail` of Miku's backend (backend/README.md, "POST /analyze-photo") → what the
 * user is told. Unknown details fall back to the status.
 */
export function errorFromResponse(status: number, body: unknown): PhotoErrorKind {
  const detail = isObject(body) ? body.detail : undefined;
  switch (status) {
    case 403:
      return detail === 'origin_not_allowed' ? 'origin' : 'server';
    case 408:
      // the backend gave up waiting for the upload body (slow network), `upload_timeout`
      return 'upload_timeout';
    case 413:
      return 'too_large';
    case 415:
      return 'unsupported';
    case 422: {
      const fields = invalidFields(detail);
      if (fields.has('lat') || fields.has('lon')) return 'bad_coords';
      if (fields.has('consent')) return 'consent';
      if (fields.has('photo')) return 'unsupported';
      return 'bad_request';
    }
    case 429:
      return detail === 'busy' ? 'busy' : detail === 'daily_limit_reached' ? 'daily_limit' : 'rate_limited';
    case 502:
      return detail === 'photo_ai_refused' ? 'ai_refused' : 'ai_failed';
    case 504:
      return 'ai_failed';
    case 503:
      return 'unavailable';
    default:
      return 'server';
  }
}

/** `Retry-After` in seconds (delta form; an HTTP date is converted). */
export function retryAfterSeconds(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - now) / 1000));
}

export interface AnalyzeRequest {
  apiUrl: string;
  photo: Blob;
  /** The point the user chose (map or geolocation); never taken from EXIF. */
  at: LonLat | null;
  /** Interface language: the AI writes its explanation in it (the backend's default is ru). */
  lang?: Lang;
  /** "Показать мою метку другим (без фото)": the server keeps a ~50 m mark for 10 min (needs `at`). */
  share?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** 5 decimals ≈ 1 m: enough to attach a point to an aryk within 40 m, no finer (data minimisation). */
export const COORD_SEND_DIGITS = 5;

export function photoForm(photo: Blob, at: LonLat | null, lang: Lang = 'ru', share = false): FormData {
  const form = new FormData();
  // never the user's file name (it often holds the shot's date and time)
  form.append('photo', photo, uploadName(photo.type));
  if (at) {
    form.append('lat', at[1].toFixed(COORD_SEND_DIGITS));
    form.append('lon', at[0].toFixed(COORD_SEND_DIGITS));
  }
  form.append('lang', lang);
  // a mark without a point means nothing: the field is sent only with one
  if (share && at) form.append('share', 'true');
  form.append('consent', 'true');
  return form;
}

export async function analyzePhoto({ apiUrl, photo, at, lang = 'ru', share = false, signal, timeoutMs = ANALYZE_TIMEOUT_MS, fetchImpl = fetch }: AnalyzeRequest): Promise<AnalyzeOutcome> {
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
    const response = await fetchImpl(`${apiUrl}/analyze-photo`, {
      method: 'POST',
      body: photoForm(photo, at, lang, share),
      signal: controller.signal,
      credentials: 'omit',
      mode: 'cors',
    });
    const body: unknown = await response.json().catch(() => null);
    if (controller.signal.aborted) return { ok: false, error: timedOut ? 'timeout' : 'aborted' };
    if (!response.ok) {
      const error: PhotoError = { ok: false, error: errorFromResponse(response.status, body), status: response.status };
      const retryAfterS = response.status === 429 ? retryAfterSeconds(response.headers.get('Retry-After')) : undefined;
      return retryAfterS === undefined ? error : { ...error, retryAfterS };
    }
    const analysis = parseAnalysis(body);
    return analysis ? { ok: true, analysis } : { ok: false, error: 'bad_response' };
  } catch {
    if (timedOut) return { ok: false, error: 'timeout' };
    if (controller.signal.aborted) return { ok: false, error: 'aborted' };
    // fetch rejects only when the request never got an answer: no network, DNS, CORS, server down
    return { ok: false, error: 'offline' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}
