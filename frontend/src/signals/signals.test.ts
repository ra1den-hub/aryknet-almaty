import { describe, expect, it, vi } from 'vitest';
import { photoForm } from '../photo/api';
import { parseAnalysis } from '../photo/contract';
import ru from '../i18n/ru.json';
import kk from '../i18n/kk.json';
import { DEFAULT_TTL_S, fetchSignals, liveAt, MAX_SIGNALS, minutesAgo, parseSignals, signalMarks, SIGNALS_POLL_MS } from './api';

const T0 = 1_700_000_000_000;
const sig = (over: Record<string, unknown> = {}) => ({ lat: 43.2456, lon: 76.9478, verdict: 'clean', area: 'pilot', age_s: 30, ...over });

describe('parseSignals', () => {
  it('keeps valid marks and drops the rest', () => {
    const snap = parseSignals(
      {
        ttl_s: 600,
        signals: [
          sig(),
          sig({ verdict: 'not_aryk' }),
          sig({ lat: 'x' }),
          sig({ lat: 91 }),
          sig({ age_s: -1 }),
          sig({ age_s: 600 }),
          sig({ area: null, verdict: 'flooded' }),
          null,
          'junk',
        ],
      },
      T0,
    );
    expect(snap?.signals).toEqual([
      { lat: 43.2456, lon: 76.9478, verdict: 'clean', area: 'pilot', ageS: 30 },
      { lat: 43.2456, lon: 76.9478, verdict: 'flooded', area: null, ageS: 30 },
    ]);
    expect(snap?.receivedAt).toBe(T0);
  });

  it('not a list → null; no ttl → 10 min; at most 200', () => {
    expect(parseSignals(null, T0)).toBeNull();
    expect(parseSignals({ signals: 'x' }, T0)).toBeNull();
    const many = parseSignals({ signals: Array.from({ length: 300 }, () => sig()) }, T0);
    expect(many?.ttlS).toBe(DEFAULT_TTL_S);
    expect(many?.signals).toHaveLength(MAX_SIGNALS);
  });

  it('never carries anything but the coarse fields', () => {
    const snap = parseSignals({ signals: [sig({ photo: 'data:…', ip: '1.1.1.1', explanation: 'x' })] }, T0);
    expect(Object.keys(snap!.signals[0]!).sort()).toEqual(['ageS', 'area', 'lat', 'lon', 'verdict']);
  });
});

describe('ages', () => {
  it('"N min ago" grows from the moment the list arrived; marks expire on time', () => {
    const snap = parseSignals({ ttl_s: 600, signals: [sig({ age_s: 50 }), sig({ age_s: 500, lat: 43.25 })] }, T0)!;
    expect(minutesAgo(snap.signals[0]!, T0, T0)).toBe(0);
    expect(minutesAgo(snap.signals[0]!, T0, T0 + 10_000)).toBe(1);
    expect(liveAt(snap, T0 + 99_000)).toHaveLength(2);
    expect(liveAt(snap, T0 + 100_000)).toHaveLength(1);
  });
});

describe('signalMarks', () => {
  it('one marker per cell: the newest check leads, the rest are counted', () => {
    const snap = parseSignals({ signals: [sig({ age_s: 300, verdict: 'ok' }), sig({ age_s: 60, verdict: 'flooded' }), sig({ lat: 43.25, age_s: 10 })] }, T0)!;
    const marks = signalMarks(snap.signals, T0, T0);
    expect(marks).toHaveLength(2);
    expect(marks[0]).toMatchObject({ at: [76.9478, 43.25], verdict: 'clean', minutes: 0, more: 0 });
    expect(marks[1]).toMatchObject({ at: [76.9478, 43.2456], verdict: 'flooded', minutes: 1, more: 1 });
  });
});

describe('fetchSignals', () => {
  it('GET without credentials; parses the answer', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ttl_s: 600, signals: [sig()] }), { status: 200 }));
    const out = await fetchSignals('http://api', { fetchImpl, now: () => T0 });
    expect(fetchImpl).toHaveBeenCalledWith('http://api/signals', expect.objectContaining({ method: 'GET', credentials: 'omit' }));
    expect(out).toEqual({ ok: true, snapshot: expect.objectContaining({ receivedAt: T0, signals: [expect.objectContaining({ verdict: 'clean' })] }) });
  });

  it('429 gives Retry-After; network errors and bad bodies fail quietly', async () => {
    const limited = await fetchSignals('http://api', { fetchImpl: async () => new Response('{"detail":"rate_limited"}', { status: 429, headers: { 'Retry-After': '20' } }) });
    expect(limited).toEqual({ ok: false, retryAfterS: 20 });
    expect(await fetchSignals('http://api', { fetchImpl: async () => Promise.reject(new TypeError('offline')) })).toEqual({ ok: false });
    expect(await fetchSignals('http://api', { fetchImpl: async () => new Response('<html>', { status: 200 }) })).toEqual({ ok: false });
  });

  it('polls between 30 and 60 s', () => {
    expect(SIGNALS_POLL_MS).toBeGreaterThanOrEqual(30_000);
    expect(SIGNALS_POLL_MS).toBeLessThanOrEqual(60_000);
  });
});

describe('sharing from the photo check', () => {
  const photo = new Blob(['x'], { type: 'image/jpeg' });
  it('share is sent only when asked and with a point', () => {
    expect(photoForm(photo, [76.9, 43.2], 'ru', true).get('share')).toBe('true');
    expect(photoForm(photo, [76.9, 43.2], 'ru', false).get('share')).toBeNull();
    expect(photoForm(photo, null, 'ru', true).get('share')).toBeNull();
    expect(photoForm(photo, [76.9, 43.2]).get('share')).toBeNull();
  });

  it('the answer says whether a mark was kept', () => {
    const base = { verdict: 'clean', is_aryk: true, classes: [], k_clog: 0.5, confidence: 'high', explanation: 'x', location: null, model: 'm' };
    expect(parseAnalysis({ ...base, shared: true })?.shared).toBe(true);
    expect(parseAnalysis(base)?.shared).toBe(false);
    expect(parseAnalysis({ ...base, shared: 'yes' })?.shared).toBe(false);
  });
});

describe('texts', () => {
  it('every signals key has a Kazakh text', () => {
    const missing = Object.keys(ru).filter((k) => (k.startsWith('signals.') || k.startsWith('photo.share')) && !(k in kk));
    expect(missing).toEqual([]);
  });

  it('the consent and the share hint say what is kept and that the photo is not', () => {
    expect(ru['photo.consent']).toMatch(/не сохраняется/);
    expect(ru['photo.share']).toMatch(/без фото/);
    expect(ru['photo.share.hint']).toMatch(/±50 м/);
    expect(ru['photo.share.hint']).toMatch(/10 минут/);
    expect(kk['photo.share']).toMatch(/фотосыз/);
  });
});
