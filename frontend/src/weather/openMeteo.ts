/**
 * Real weather in Almaty from Open-Meteo (https://open-meteo.com, no key, CC BY 4.0): what is happening now and
 * in the next 24 hours, turned into one of four states for the banner above the model. Front-end only: the
 * browser asks `api.open-meteo.com` directly (CSP connect-src); any failure hides the banner.
 */

/** Almaty, the centre (the city's aryk network lies within a few km of it). */
export const ALMATY = { lat: 43.2389, lon: 76.8897 } as const;
export const OPEN_METEO_HOST = 'https://api.open-meteo.com';
/** Weather does not change faster than this; the banner refreshes on this period. */
export const WEATHER_REFRESH_MS = 15 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;

/** Below this a rate is a trace, not rain (mm/h). */
export const RAIN_MIN_MM_H = 0.1;
/** Degree-day melt factor for snow, mm of water per °C per day: the usual 3–5 range (an estimate). */
export const MELT_FACTOR_MM_PER_C_DAY = [3, 5] as const;

/**
 * Off with `VITE_LIVE_DATA=off` (e2e builds that must make no extra requests).
 */
export const WEATHER_ENABLED = import.meta.env.VITE_LIVE_DATA !== 'off';

export function weatherUrl(): string {
  const q = new URLSearchParams({
    latitude: String(ALMATY.lat),
    longitude: String(ALMATY.lon),
    current: 'temperature_2m,precipitation,rain,showers,snowfall,snow_depth',
    hourly: 'precipitation,rain,showers,snowfall,temperature_2m',
    forecast_hours: '24',
    timezone: 'Asia/Almaty',
  });
  return `${OPEN_METEO_HOST}/v1/forecast?${q.toString()}`;
}

export interface WeatherNow {
  /** °C */
  tempC: number;
  /** Liquid precipitation falling now, mm/h. */
  rainNowMmH: number;
  /** Snow on the ground, m. */
  snowDepthM: number;
  /** Snowfall now, cm/h. */
  snowNowCmH: number;
  /** Next 24 h: the heaviest hour of liquid precipitation (mm/h) and its local time ("18:00"), or null. */
  rainPeak: { mmH: number; at: string } | null;
  /** Next 24 h totals: all precipitation (mm water) and snowfall (cm). */
  precip24Mm: number;
  snow24Cm: number;
}

export type WeatherState =
  | { kind: 'rain'; now: boolean; mmH: number; at: string | null; w: WeatherNow }
  | { kind: 'melt'; mmH: [number, number]; mmDay: [number, number]; w: WeatherNow }
  | { kind: 'frost'; w: WeatherNow }
  | { kind: 'dry'; w: WeatherNow };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const nonNeg = (v: unknown): number => Math.max(0, num(v) ?? 0);
const series = (h: Record<string, unknown>, key: string, n: number): number[] => {
  const raw = Array.isArray(h[key]) ? (h[key] as unknown[]) : [];
  return Array.from({ length: n }, (_, i) => nonNeg(raw[i]));
};

/** Open-Meteo answer → WeatherNow; `null` when it is not one (the banner then hides). */
export function parseOpenMeteo(raw: unknown): WeatherNow | null {
  if (!isObject(raw) || !isObject(raw.current) || !isObject(raw.hourly)) return null;
  const c = raw.current;
  const tempC = num(c.temperature_2m);
  if (tempC === null) return null;
  // `current` sums the preceding `interval` seconds (15 min): a rate per hour scales it up
  const interval = num(c.interval);
  const perHour = interval && interval > 0 ? 3600 / interval : 1;
  const h = raw.hourly;
  const times = Array.isArray(h.time) ? (h.time as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 24) : [];
  const n = times.length;
  const rain = series(h, 'rain', n);
  const showers = series(h, 'showers', n);
  const precip = series(h, 'precipitation', n);
  const snow = series(h, 'snowfall', n);
  let rainPeak: WeatherNow['rainPeak'] = null;
  for (let i = 0; i < n; i += 1) {
    const mmH = (rain[i] ?? 0) + (showers[i] ?? 0);
    if (mmH >= RAIN_MIN_MM_H && (!rainPeak || mmH > rainPeak.mmH)) rainPeak = { mmH, at: (times[i] ?? '').slice(11, 16) };
  }
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return {
    tempC,
    rainNowMmH: (nonNeg(c.rain) + nonNeg(c.showers)) * perHour,
    snowDepthM: nonNeg(c.snow_depth),
    snowNowCmH: nonNeg(c.snowfall) * perHour,
    rainPeak,
    precip24Mm: sum(precip),
    snow24Cm: sum(snow),
  };
}

/**
 * Degree-day snowmelt: melt (mm/day) = factor × T (°C above 0), factor 3–5 mm/(°C·day).
 * Spread evenly over the day it is a mm/h equivalent the model can take as rain. An estimate.
 */
export function meltEstimate(tempC: number): { mmDay: [number, number]; mmH: [number, number] } {
  const t = Math.max(0, tempC);
  const [lo, hi] = MELT_FACTOR_MM_PER_C_DAY;
  return { mmDay: [lo * t, hi * t], mmH: [(lo * t) / 24, (hi * t) / 24] };
}

/** Rain (now or in 24 h) > snowmelt (snow on the ground and above zero) > frost (≤ 0 °C) > dry. */
export function classifyWeather(w: WeatherNow): WeatherState {
  if (w.rainNowMmH >= RAIN_MIN_MM_H) {
    const peak = w.rainPeak && w.rainPeak.mmH > w.rainNowMmH ? w.rainPeak : null;
    return { kind: 'rain', now: true, mmH: peak ? peak.mmH : w.rainNowMmH, at: peak ? peak.at : null, w };
  }
  if (w.rainPeak) return { kind: 'rain', now: false, mmH: w.rainPeak.mmH, at: w.rainPeak.at, w };
  if (w.snowDepthM > 0 && w.tempC > 0) {
    const { mmDay, mmH } = meltEstimate(w.tempC);
    return { kind: 'melt', mmH, mmDay, w };
  }
  if (w.tempC <= 0) return { kind: 'frost', w };
  return { kind: 'dry', w };
}

/** The model takes whole mm/h from 1: a real rate shown on the model is rounded, never below 1. */
export const modelRain = (mmH: number): number => Math.min(80, Math.max(1, Math.round(mmH)));

export async function fetchWeather({ signal, fetchImpl = fetch }: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<WeatherState | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const forward = () => controller.abort();
  signal?.addEventListener('abort', forward, { once: true });
  try {
    const response = await fetchImpl(weatherUrl(), { signal: controller.signal, credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer' });
    if (!response.ok) return null;
    const w = parseOpenMeteo(await response.json().catch(() => null));
    return w ? classifyWeather(w) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

/**
 * Real time: the rain the model takes *now* (whole mm/h, 0 allowed). Rain falling now as it is; snowmelt as
 * the middle of its estimate; a forecast, frost or dry weather give 0 (the forecast goes to the model only
 * through "На модели").
 */
export function realTimeRain(state: WeatherState): number {
  switch (state.kind) {
    case 'rain':
      return Math.min(80, Math.round(state.w.rainNowMmH));
    case 'melt':
      return Math.min(80, Math.round((state.mmH[0] + state.mmH[1]) / 2));
    default:
      return 0;
  }
}
