import { describe, expect, it, vi } from 'vitest';
import ru from '../i18n/ru.json';
import kk from '../i18n/kk.json';
import { classifyWeather, fetchWeather, meltEstimate, modelRain, parseOpenMeteo, realTimeRain, weatherUrl, type WeatherNow } from './openMeteo';

const hours = (n: number, from = 14) => Array.from({ length: n }, (_, i) => `2026-12-08T${String((from + i) % 24).padStart(2, '0')}:00`);
const zeros = (n = 24) => Array.from({ length: n }, () => 0);

function answer({ t = 10, rainNow = 0, snowDepth = 0, snowNow = 0, hourlyRain = zeros(), hourlySnow = zeros(), precip = zeros() } = {}) {
  return {
    current: { time: '2026-12-08T14:15', interval: 900, temperature_2m: t, precipitation: rainNow, rain: rainNow, showers: 0, snowfall: snowNow, snow_depth: snowDepth },
    hourly: { time: hours(24), precipitation: precip, rain: hourlyRain, showers: zeros(), snowfall: hourlySnow, temperature_2m: zeros().map(() => t) },
  };
}

const base: WeatherNow = { tempC: 10, rainNowMmH: 0, snowDepthM: 0, snowNowCmH: 0, rainPeak: null, precip24Mm: 0, snow24Cm: 0 };

describe('weatherUrl', () => {
  it('asks Open-Meteo for Almaty: current and 24 h of rain, snow, temperature, snow depth; no key', () => {
    const url = new URL(weatherUrl());
    expect(url.origin).toBe('https://api.open-meteo.com');
    expect(Number(url.searchParams.get('latitude'))).toBeCloseTo(43.24, 1);
    expect(Number(url.searchParams.get('longitude'))).toBeCloseTo(76.89, 1);
    expect(url.searchParams.get('current')).toMatch(/temperature_2m.*precipitation.*snowfall.*snow_depth/);
    expect(url.searchParams.get('forecast_hours')).toBe('24');
    expect(url.search).not.toMatch(/key/i);
  });
});

describe('parseOpenMeteo', () => {
  it('turns the 15-min current sum into mm/h and finds the 24 h peak', () => {
    const rain = zeros();
    rain[4] = 2.5;
    rain[9] = 6.2;
    const w = parseOpenMeteo(answer({ rainNow: 0.3, hourlyRain: rain, precip: rain }))!;
    expect(w.rainNowMmH).toBeCloseTo(1.2);
    expect(w.rainPeak).toEqual({ mmH: 6.2, at: '23:00' });
    expect(w.precip24Mm).toBeCloseTo(8.7);
  });

  it('not an answer → null', () => {
    expect(parseOpenMeteo(null)).toBeNull();
    expect(parseOpenMeteo({ error: true, reason: 'x' })).toBeNull();
    expect(parseOpenMeteo({ current: { temperature_2m: 'x' }, hourly: {} })).toBeNull();
  });

  it('missing or bad hourly values count as 0', () => {
    const w = parseOpenMeteo({ current: { temperature_2m: 3, interval: 900 }, hourly: { time: hours(2), rain: [null, -5] } })!;
    expect(w.rainPeak).toBeNull();
    expect(w.rainNowMmH).toBe(0);
  });
});

describe('classifyWeather', () => {
  it('rain now, rain expected', () => {
    expect(classifyWeather({ ...base, rainNowMmH: 2 })).toMatchObject({ kind: 'rain', now: true, mmH: 2, at: null });
    expect(classifyWeather({ ...base, rainNowMmH: 2, rainPeak: { mmH: 7, at: '18:00' } })).toMatchObject({ kind: 'rain', now: true, mmH: 7, at: '18:00' });
    expect(classifyWeather({ ...base, rainPeak: { mmH: 4.5, at: '03:00' } })).toMatchObject({ kind: 'rain', now: false, mmH: 4.5 });
  });

  it('snowmelt: snow on the ground and above zero, 3–5 mm/day per °C → mm/h', () => {
    const s = classifyWeather({ ...base, tempC: 6, snowDepthM: 0.1 });
    expect(s.kind).toBe('melt');
    if (s.kind !== 'melt') return;
    expect(s.mmDay).toEqual([18, 30]);
    expect(s.mmH[0]).toBeCloseTo(0.75);
    expect(s.mmH[1]).toBeCloseTo(1.25);
  });

  it('frost at or below zero, dry otherwise; rain wins over melt', () => {
    expect(classifyWeather({ ...base, tempC: -4, snowDepthM: 0.08 }).kind).toBe('frost');
    expect(classifyWeather({ ...base, tempC: 0 }).kind).toBe('frost');
    expect(classifyWeather({ ...base, tempC: 12 }).kind).toBe('dry');
    expect(classifyWeather({ ...base, tempC: 3, snowDepthM: 0.2, rainPeak: { mmH: 1, at: '10:00' } }).kind).toBe('rain');
  });

  it('traces under 0.1 mm/h are not rain', () => {
    expect(classifyWeather({ ...base, rainNowMmH: 0.05 }).kind).toBe('dry');
  });
});

describe('meltEstimate and modelRain', () => {
  it('no melt below zero', () => {
    expect(meltEstimate(-3)).toEqual({ mmDay: [0, 0], mmH: [0, 0] });
  });
  it('the model takes whole mm/h, from 1 to 80', () => {
    expect(modelRain(0.3)).toBe(1);
    expect(modelRain(6.6)).toBe(7);
    expect(modelRain(120)).toBe(80);
  });
});

describe('realTimeRain', () => {
  it('rain falling now as it is, snowmelt as the middle of the estimate, forecast / frost / dry as 0', () => {
    expect(realTimeRain(classifyWeather({ ...base, rainNowMmH: 2.4, rainPeak: { mmH: 9, at: '18:00' } }))).toBe(2);
    expect(realTimeRain(classifyWeather({ ...base, rainPeak: { mmH: 9, at: '18:00' } }))).toBe(0);
    expect(realTimeRain(classifyWeather({ ...base, tempC: 12, snowDepthM: 0.2 }))).toBe(2); // 1.5–2.5 mm/h
    expect(realTimeRain(classifyWeather({ ...base, tempC: -4 }))).toBe(0);
    expect(realTimeRain(classifyWeather({ ...base, tempC: 18 }))).toBe(0);
    expect(realTimeRain(classifyWeather({ ...base, rainNowMmH: 500 }))).toBe(80);
  });
});

describe('fetchWeather', () => {
  it('no credentials, no referrer; failures give null (the banner hides)', async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify(answer({ t: -4.4, snowDepth: 0.08 })), { status: 200 }));
    expect(await fetchWeather({ fetchImpl: ok })).toMatchObject({ kind: 'frost' });
    expect(ok).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/), expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' }));
    expect(await fetchWeather({ fetchImpl: async () => new Response('{}', { status: 500 }) })).toBeNull();
    expect(await fetchWeather({ fetchImpl: async () => Promise.reject(new TypeError('offline')) })).toBeNull();
    expect(await fetchWeather({ fetchImpl: async () => new Response('<html>', { status: 200 }) })).toBeNull();
  });
});

describe('texts', () => {
  it('every weather key has a Kazakh text; the melt is labelled an estimate', () => {
    const missing = Object.keys(ru).filter((k) => k.startsWith('weather.') && !(k in kk));
    expect(missing).toEqual([]);
    expect(ru['weather.melt']).toMatch(/оценка/);
    expect(kk['weather.melt']).toMatch(/бағалау/);
  });
});
