import { describe, expect, it, vi } from 'vitest';
import pilotRaw from '@data/areas/pilot/aryk_graph.geojson';
import almalyRaw from '@data/areas/almaly/aryk_graph.geojson';
import almalyBoundary from '@data/areas/almaly/boundary.geojson';
import paramsRaw from '@data/model_params.json';
import { areaOutline, areaTraits } from '../data/dataset';
import type { BBox, Dataset } from '../data/types';
import { indexGraph } from '../engine/graph';
import { run } from '../engine/graphEngine';
import type { LonLat, ModelParams } from '../engine/types';
import { midpoint } from '../lib/geo';
import { initialSimState, simReducer, toSimInput } from '../state/simState';
import { analyzePhoto, errorFromResponse, MANUAL_FALLBACK, photoForm, resolveApiUrl, retryAfterSeconds } from './api';
import { EXPLANATION_MAX, parseAnalysis } from './contract';
import { checkPhotoFile, PHOTO_MAX_BYTES, uploadName } from './file';
import { AREA_EDGE_M, appliedKey, insideArea, locatePlace, nearestAryk, photoFrame, placeFromAnalysis, SNAP_MAX_M, type PlaceContext } from './place';
import ru from '../i18n/ru.json';
import kk from '../i18n/kk.json';

const params = (paramsRaw as ModelParams).runtime;
const graph = indexGraph(pilotRaw);
const bbox = graph.meta.bbox as BBox;
const outline = areaOutline(graph, bbox, null);
const dataset: Dataset = {
  area: 'pilot',
  graph,
  params,
  background: { type: 'FeatureCollection', features: [] },
  buildings: null,
  scenarios: [],
  bbox,
  outline,
  traits: areaTraits(graph),
  isMock: false,
};
const almaly = indexGraph(almalyRaw);
const almalyOutline = areaOutline(almaly, almaly.meta.bbox as BBox, almalyBoundary);
/** The pilot open, Almaly built next to it (registry order: pilot first). */
const ctx: PlaceContext = { area: 'pilot', graph, outline, others: new Map([['almaly', almalyOutline]]) };
/** The same from Almaly's side. */
const almalyCtx: PlaceContext = { area: 'almaly', graph: almaly, outline: almalyOutline, others: new Map([['pilot', outline]]) };
const ALMALY_EDGE = 'a_n347_n350_R';
const almalyEdge = almaly.arykById.get(ALMALY_EDGE);
if (!almalyEdge) throw new Error(`${ALMALY_EDGE} is missing from the almaly graph`);
const onAlmalyEdge = midpoint(almalyEdge.coords);
/** The scenario chips' clog: 90 % here floods n024 at 35 mm/h (data/scenarios.json). */
const EDGE = 'a_n008_n014_R';
const ZONE = 'n024';
const edge = graph.arykById.get(EDGE);
if (!edge) throw new Error(`${EDGE} is missing from the pilot graph`);
const onEdge = midpoint(edge.coords);
/** Almaty, Medeu side: far outside the pilot frame. */
const CITY: LonLat = [77.0583, 43.1572];

const ok = {
  is_aryk: true,
  verdict: 'clean',
  verdicts: ['clean', 'repair'],
  classes: ['leaves', 'litter', 'something_new'],
  k_clog: 0.6,
  confidence: 'medium',
  explanation: 'Лоток забит листвой и пакетами примерно на две трети.',
  location: { area: 'pilot', in_area: true, in_pilot: true, edge_id: EDGE, street: 'Назарбаева', distance_m: 12.3 },
  privacy: { faces_blurred: 1, plates_blurred: 0 },
  model: 'claude-opus-5-5',
  source: 'ai',
};

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });

describe('parseAnalysis', () => {
  it('keeps the contract fields and drops what it does not know', () => {
    const a = parseAnalysis(ok);
    expect(a).not.toBeNull();
    expect(a?.verdict).toBe('clean');
    expect(a?.verdicts).toEqual(['repair']); // the main verdict is not repeated
    expect(a?.classes).toEqual(['leaves', 'litter']);
    expect(a?.k_clog).toBe(0.6);
    expect(a?.confidence).toBe('medium');
    // the deprecated in_pilot is not read
    expect(a?.location).toEqual({ area: 'pilot', in_area: true, edge_id: EDGE, street: 'Назарбаева', distance_m: 12.3 });
    expect(parseAnalysis({ ...ok, location: { in_pilot: true, edge_id: EDGE } })?.location).toBeNull();
    expect(parseAnalysis({ ...ok, location: { area: null, in_area: false, in_pilot: false, edge_id: null, street: null, distance_m: null } })?.location).toEqual({
      area: null,
      in_area: false,
      edge_id: null,
      street: null,
      distance_m: null,
    });
    expect(a?.model).toBe('claude-opus-5-5');
  });

  it('rejects an answer without a known verdict', () => {
    expect(parseAnalysis(null)).toBeNull();
    expect(parseAnalysis('ok')).toBeNull();
    expect(parseAnalysis({ ...ok, verdict: 'demolish' })).toBeNull();
    expect(parseAnalysis({ ...ok, verdict: undefined })).toBeNull();
  });

  it('normalises optional parts: k_clog, confidence, location, explanation', () => {
    const a = parseAnalysis({ verdict: 'flooded', k_clog: 1.7, confidence: 'certain', location: { in_area: 'yes' }, explanation: 'x'.repeat(400) });
    expect(a?.k_clog).toBe(1);
    expect(a?.confidence).toBe('low');
    expect(a?.location).toBeNull();
    expect(a?.explanation.length).toBe(EXPLANATION_MAX);
    expect(a?.is_aryk).toBe(true);
    expect(parseAnalysis({ verdict: 'ok', k_clog: null })?.k_clog).toBeNull();
    expect(parseAnalysis({ verdict: 'not_aryk' })?.is_aryk).toBe(false);
    // not an aryk: the server's k_clog 0 is not an estimate, classes are empty
    const notAryk = parseAnalysis({ is_aryk: false, verdict: 'not_aryk', verdicts: ['not_aryk'], classes: [], k_clog: 0 });
    expect(notAryk?.k_clog).toBeNull();
    expect(notAryk?.verdicts).toEqual([]);
    expect(parseAnalysis({ ...ok, verdict: 'repair', classes: ['culvert_inlet'], culvert_narrowed: true })?.culvert_narrowed).toBe(true);
    expect(parseAnalysis(ok)?.culvert_narrowed).toBe(false);
    expect(parseAnalysis(ok)?.privacy).toEqual({ faces: 1, plates: 0 });
    expect(parseAnalysis({ ...ok, privacy: undefined })?.privacy).toBeNull();
    expect(parseAnalysis({ ...ok, privacy: { faces_blurred: -1, plates_blurred: 0 } })?.privacy).toBeNull();
    expect(parseAnalysis({ ...ok, location: null })?.location).toBeNull();
  });
});

describe('errors', () => {
  it('maps every documented status and detail (backend/README.md)', () => {
    expect(errorFromResponse(403, { detail: 'origin_not_allowed' })).toBe('origin');
    expect(errorFromResponse(413, { detail: 'photo_too_large' })).toBe('too_large');
    expect(errorFromResponse(415, { detail: 'unsupported_image' })).toBe('unsupported');
    expect(errorFromResponse(429, { detail: 'rate_limited' })).toBe('rate_limited');
    expect(errorFromResponse(429, { detail: 'busy' })).toBe('busy');
    expect(errorFromResponse(429, { detail: 'daily_limit_reached' })).toBe('daily_limit');
    expect(errorFromResponse(502, { detail: 'photo_ai_upstream_error' })).toBe('ai_failed');
    expect(errorFromResponse(502, { detail: 'photo_ai_bad_output' })).toBe('ai_failed');
    expect(errorFromResponse(502, { detail: 'photo_ai_refused' })).toBe('ai_refused');
    expect(errorFromResponse(503, { detail: 'photo_ai_unavailable' })).toBe('unavailable');
    expect(errorFromResponse(500, null)).toBe('server');
    expect(errorFromResponse(403, null)).toBe('server');
  });

  it('reads FastAPI 422 locations: coordinates, consent, photo, anything else', () => {
    const loc = (...fields: string[]) => ({ detail: fields.map((f) => ({ loc: ['body', f], msg: 'x', type: 'x' })) });
    expect(errorFromResponse(422, loc('lat'))).toBe('bad_coords');
    expect(errorFromResponse(422, loc('consent', 'lon'))).toBe('bad_coords');
    expect(errorFromResponse(422, loc('consent'))).toBe('consent');
    expect(errorFromResponse(422, loc('photo'))).toBe('unsupported');
    expect(errorFromResponse(422, loc('extra'))).toBe('bad_request');
    expect(errorFromResponse(422, { detail: 'not multipart' })).toBe('bad_request');
  });

  it('reads Retry-After in seconds or as a date', () => {
    expect(retryAfterSeconds('42')).toBe(42);
    expect(retryAfterSeconds(null)).toBeUndefined();
    expect(retryAfterSeconds('soon')).toBeUndefined();
    expect(retryAfterSeconds('Thu, 01 Jan 2026 00:01:00 GMT', Date.parse('Thu, 01 Jan 2026 00:00:00 GMT'))).toBe(60);
  });

  it('offers the manual estimate only when the AI is not there', () => {
    expect([...MANUAL_FALLBACK].sort()).toEqual(['offline', 'unavailable']);
  });
});

describe('analyzePhoto', () => {
  const at: LonLat = [76.95123456, 43.2451234];

  it('posts the photo, the chosen point and the consent; parses 200', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => jsonResponse(200, ok));
    const out = await analyzePhoto({ apiUrl: 'http://api.test', photo, at, fetchImpl });
    expect(out).toMatchObject({ ok: true, analysis: { verdict: 'clean', k_clog: 0.6 } });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('http://api.test/analyze-photo');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('omit');
    const form = init?.body as FormData;
    expect(form.get('consent')).toBe('true');
    expect(form.get('lat')).toBe('43.24512');
    expect(form.get('lon')).toBe('76.95123');
    expect(form.get('photo')).toBeInstanceOf(Blob);
  });

  it('sends coordinates to 5 decimals (~1 m), not finer', () => {
    const form = photoForm(photo, [76.951239, 43.245126]);
    expect(form.get('lat')).toBe('43.24513');
    expect(form.get('lon')).toBe('76.95124');
    for (const key of ['lat', 'lon']) expect(String(form.get(key)).split('.')[1]).toHaveLength(5);
  });

  it('uploads under a neutral name by type, never the original file name', () => {
    const cases = [
      ['image/jpeg', 'IMG_20260514_183207.jpg', 'photo.jpg'],
      ['image/png', 'Screenshot 2026-05-14 at 18.32.07.png', 'photo.png'],
      ['image/webp', 'PXL_20260514_183207123.webp', 'photo.webp'],
    ] as const;
    for (const [type, original, sent] of cases) {
      const file = new File([new Uint8Array([1, 2, 3])], original, { type });
      const uploaded = photoForm(file, null).get('photo') as File;
      expect(uploaded.name).toBe(sent);
      expect(uploaded.type).toBe(type);
      expect(uploaded.size).toBe(3);
    }
    expect(uploadName('application/octet-stream')).toBe('photo');
  });

  it('sends no coordinates without a point', () => {
    const form = photoForm(photo, null);
    expect(form.has('lat')).toBe(false);
    expect(form.has('lon')).toBe(false);
  });

  it('asks for the explanation in the interface language (ru by default)', async () => {
    expect(photoForm(photo, null).get('lang')).toBe('ru');
    expect(photoForm(photo, null, 'kk').get('lang')).toBe('kk');
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => jsonResponse(200, ok));
    await analyzePhoto({ apiUrl: 'http://api.test', photo, at: null, lang: 'kk', fetchImpl });
    expect((fetchImpl.mock.calls[0]?.[1]?.body as FormData).get('lang')).toBe('kk');
  });

  it('maps 408 upload_timeout (slow network) to its own error, with a text in both languages', async () => {
    expect(errorFromResponse(408, { detail: 'upload_timeout' })).toBe('upload_timeout');
    const slow = await analyzePhoto({ apiUrl: 'http://api.test', photo, at: null, fetchImpl: async () => jsonResponse(408, { detail: 'upload_timeout' }) });
    expect(slow).toEqual({ ok: false, error: 'upload_timeout', status: 408 });
    expect(ru['photo.error.upload_timeout']).toBe('Медленная сеть — фото не успело загрузиться. Попробуйте ещё раз');
    expect(kk['photo.error.upload_timeout']).toBeTruthy();
  });

  it('passes Retry-After of 429 busy on (the countdown of "Проверить")', async () => {
    const busy = await analyzePhoto({
      apiUrl: 'http://api.test',
      photo,
      at: null,
      fetchImpl: async () => new Response(JSON.stringify({ detail: 'busy' }), { status: 429, headers: { 'Retry-After': '5' } }),
    });
    expect(busy).toEqual({ ok: false, error: 'busy', status: 429, retryAfterS: 5 });
  });

  it('maps 503 photo_ai_unavailable and 413', async () => {
    const off = await analyzePhoto({ apiUrl: 'http://api.test', photo, at: null, fetchImpl: async () => jsonResponse(503, { detail: 'photo_ai_unavailable' }) });
    expect(off).toEqual({ ok: false, error: 'unavailable', status: 503 });
    const big = await analyzePhoto({ apiUrl: 'http://api.test', photo, at: null, fetchImpl: async () => jsonResponse(413, { detail: 'photo_too_large' }) });
    expect(big).toEqual({ ok: false, error: 'too_large', status: 413 });
    const limited = await analyzePhoto({
      apiUrl: 'http://api.test',
      photo,
      at: null,
      fetchImpl: async () => new Response(JSON.stringify({ detail: 'busy' }), { status: 429, headers: { 'Retry-After': '30' } }),
    });
    expect(limited).toEqual({ ok: false, error: 'busy', status: 429, retryAfterS: 30 });
  });

  it('treats a rejected fetch as offline and a broken body as bad_response', async () => {
    const offline = await analyzePhoto({ apiUrl: 'http://api.test', photo, at: null, fetchImpl: async () => Promise.reject(new TypeError('Failed to fetch')) });
    expect(offline).toEqual({ ok: false, error: 'offline' });
    const broken = await analyzePhoto({ apiUrl: 'http://api.test', photo, at: null, fetchImpl: async () => new Response('<html>', { status: 200 }) });
    expect(broken).toEqual({ ok: false, error: 'bad_response' });
  });

  /** fetch that never answers until its signal aborts, like a slow AI. */
  const hanging = (_url: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

  it('distinguishes a cancel by the user from a timeout', async () => {
    const user = new AbortController();
    const pending = analyzePhoto({ apiUrl: 'http://api.test', photo, at: null, signal: user.signal, fetchImpl: hanging });
    user.abort();
    expect(await pending).toEqual({ ok: false, error: 'aborted' });
    expect(await analyzePhoto({ apiUrl: 'http://api.test', photo, at: null, timeoutMs: 5, fetchImpl: hanging })).toEqual({ ok: false, error: 'timeout' });
  });

  it('resolves the backend address: env, dev default, none in a production build', () => {
    expect(resolveApiUrl('https://api.aryknet.kz/', null)).toBe('https://api.aryknet.kz');
    expect(resolveApiUrl(undefined, 'http://localhost:8000')).toBe('http://localhost:8000');
    expect(resolveApiUrl(undefined, null)).toBeNull();
    expect(resolveApiUrl('  ', null)).toBeNull();
  });
});

describe('checkPhotoFile', () => {
  it('accepts JPEG/PNG/WebP up to 8 MB', () => {
    expect(checkPhotoFile({ type: 'image/jpeg', size: 1000 })).toBeNull();
    expect(checkPhotoFile({ type: 'image/webp', size: PHOTO_MAX_BYTES })).toBeNull();
    expect(checkPhotoFile({ type: 'image/png', size: PHOTO_MAX_BYTES + 1 })).toBe('size');
    expect(checkPhotoFile({ type: 'image/heic', size: 1000 })).toBe('type');
    expect(checkPhotoFile({ type: 'application/pdf', size: 1000 })).toBe('type');
    expect(checkPhotoFile({ type: 'image/jpeg', size: 0 })).toBe('empty');
  });
});

describe('place of the photo', () => {
  it('snaps a point on an aryk to that aryk, inside the open area', () => {
    expect(nearestAryk(graph, onEdge)?.distanceM).toBeLessThan(1);
    const place = locatePlace(ctx, onEdge);
    expect(place.kind).toBe('area');
  });

  it('uses the graph frame like the backend, its 40 m snap and 10 m edge tolerance', () => {
    expect(SNAP_MAX_M).toBe(40);
    expect(AREA_EDGE_M).toBe(10);
    const [w, s0] = [bbox[0], bbox[1]];
    // the south-west corner of the bbox is outside the rotated frame
    expect(insideArea(outline, [w + 1e-5, s0 + 1e-5])).toBe(false);
    expect(insideArea(outline, onEdge)).toBe(true);
  });

  it('puts a far point on the city map and no point nowhere', () => {
    expect(locatePlace(ctx, CITY)).toEqual({ kind: 'city', at: CITY });
    expect(locatePlace(ctx, null)).toEqual({ kind: 'none' });
  });

  it('a point in another built area means "open that area"', () => {
    expect(locatePlace(ctx, onAlmalyEdge)).toEqual({ kind: 'other', at: onAlmalyEdge, area: 'almaly', edgeId: null, distanceM: null });
    // and from Almaly the same point is right here
    expect(locatePlace(almalyCtx, onAlmalyEdge)).toMatchObject({ kind: 'area', edgeId: ALMALY_EDGE });
    // a pilot aryk far from the shared Nazarbayev avenue (the easternmost one, at Dostyk)
    const east = [...graph.aryks].sort((a, b) => midpoint(b.coords)[0] - midpoint(a.coords)[0])[0];
    if (!east) throw new Error('empty pilot graph');
    expect(locatePlace(almalyCtx, midpoint(east.coords))).toMatchObject({ kind: 'other', area: 'pilot' });
  });

  it('trusts the backend location, falls back to the client for an unknown edge', () => {
    const fromAi = placeFromAnalysis(ctx, { area: 'pilot', in_area: true, edge_id: EDGE, street: null, distance_m: 12.3 }, onEdge);
    expect(fromAi).toEqual({ kind: 'area', at: onEdge, edgeId: EDGE, distanceM: 12.3 });
    expect(placeFromAnalysis(ctx, { area: null, in_area: false, edge_id: null, street: null, distance_m: null }, onEdge).kind).toBe('city');
    const unknown = placeFromAnalysis(ctx, { area: 'pilot', in_area: true, edge_id: 'a_missing', street: null, distance_m: 3 }, onEdge);
    expect(unknown.kind).toBe('area');
    expect(placeFromAnalysis(ctx, null, null)).toEqual({ kind: 'none' });
  });

  it('a backend answer for another area keeps its edge for after the switch', () => {
    const other = placeFromAnalysis(ctx, { area: 'almaly', in_area: true, edge_id: ALMALY_EDGE, street: 'Дуйсенова', distance_m: 4 }, onAlmalyEdge);
    expect(other).toEqual({ kind: 'other', at: onAlmalyEdge, area: 'almaly', edgeId: ALMALY_EDGE, distanceM: 4 });
  });
});

describe('apply to the model', () => {
  it('sets k_clog on the edge through the segment card state and frames clog → zone', () => {
    const base = initialSimState(params);
    const sim = simReducer({ ...base, rain: 35, duration: 30 }, { type: 'setClog', edgeId: EDGE, value: 0.9 });
    expect(sim.clog[EDGE]).toBe(0.9);
    const clean = run(graph, params, toSimInput({ ...sim, clog: {} }));
    const clogged = run(graph, params, toSimInput(sim));
    expect(clean.zones.some((z) => z.node_id === ZONE)).toBe(false);
    expect(clogged.zones.some((z) => z.node_id === ZONE)).toBe(true);

    const points = photoFrame(dataset, sim, EDGE, 0.9, onEdge);
    const zone = graph.nodeById.get(ZONE);
    expect(points).toContainEqual([zone?.lon, zone?.lat]);
    expect(points).toContainEqual(edge.coords[0]);
    expect(points.at(-1)).toEqual(onEdge);
  });

  it('frames the aryk and the photo even when the clog floods nothing', () => {
    const sim = { rain: 5, duration: 5, clog: {} };
    const points = photoFrame(dataset, sim, EDGE, 0.05, onEdge);
    expect(points.length).toBeGreaterThanOrEqual(edge.coords.length + 1);
  });
});

describe('after apply', () => {
  it('says what the current model run says, nothing before it is ready', () => {
    expect(appliedKey(null)).toBe('photo.applied.base');
    expect(appliedKey(0)).toBe('photo.applied.calm');
    expect(appliedKey(2)).toBe('photo.applied');
  });
});

describe('photo texts', () => {
  it('every photo key has a Kazakh text', () => {
    const missing = Object.keys(ru).filter((k) => k.startsWith('photo.') && !(k in kk));
    expect(missing).toEqual([]);
  });

  it('the consent is about sending only; the privacy line is separate', () => {
    expect(ru['photo.consent']).not.toMatch(/лица|номера/);
    expect(ru['photo.privacy']).toMatch(/размываются на сервере до отправки ИИ/);
  });
});
