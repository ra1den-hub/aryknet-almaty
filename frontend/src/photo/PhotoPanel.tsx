/**
 * "Проверить фото арыка": photo, place, consent → AI verdict (or the manual estimate) →
 * optional "apply to the model". Loaded lazily on the first open (own chunk).
 *
 * The panel owns the form and the request; the map page owns the point (map clicks,
 * geolocation result), the simulation state and the camera.
 */
import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { Camera, ImagePlus, LoaderCircle, LocateFixed, MapPin, RotateCcw, TriangleAlert, X } from 'lucide-react';
import { AREA_IDS } from '../data/areas';
import { loadOutline } from '../data/dataset';
import type { AreaOutline, Dataset } from '../data/types';
import type { LonLat } from '../engine/types';
import { useI18n, type MessageKey } from '../i18n/i18n';
import { useMediaQuery, useReducedMotion } from '../hooks/useMediaQuery';
import { fmtNum, withUnit } from '../lib/format';
import { arykStreet } from '../lib/labels';
import { analyzePhoto, MANUAL_FALLBACK, PHOTO_API_URL, type PhotoErrorKind } from './api';
import type { PhotoAnalysis } from './contract';
import { checkPhotoFile, fileSizeParts, PHOTO_ACCEPT, type PhotoFileProblem } from './file';
import { locatePlace, placeFromAnalysis, type PhotoPlace, type PlaceContext } from './place';
import { ManualEstimate } from './ManualEstimate';
import { VerdictCard } from './VerdictCard';
import './photo.css';

/** What the map shows for the photo point. */
export type PhotoPinKind = 'draft' | 'area' | 'other' | 'city';
export interface PhotoPinState {
  kind: PhotoPinKind;
  /** Caption next to the marker (outside the pilot area), or null. */
  caption: string | null;
}

export interface PhotoPanelProps {
  id: string;
  dataset: Dataset;
  /** Current clog overrides of the simulation (to show whether the photo's clog is applied). */
  clog: Readonly<Record<string, number>>;
  point: LonLat | null;
  picking: boolean;
  mobile: boolean;
  onPickStart: () => void;
  onPickCancel: () => void;
  /** A point from geolocation (map clicks come through the map page). */
  onPoint: (at: LonLat | null) => void;
  onPin: (pin: PhotoPinState) => void;
  onApply: (edgeId: string, k: number, at: LonLat) => void;
  /** The point is in another built area: open it and apply the clog there. */
  onApplyElsewhere: (area: string, edgeId: string | null, k: number, at: LonLat) => void;
  /** Short title of an area ("Алмалинский район"). */
  areaTitle: (area: string) => string;
  onUndo: (edgeId: string) => void;
  onClose: () => void;
  /** Override for tests and stories; defaults to `VITE_API_URL`. */
  apiUrl?: string | null;
}

type Check =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; analysis: PhotoAnalysis; at: LonLat | null }
  | { status: 'error'; error: PhotoErrorKind; code?: number; retryAfterS?: number };

type GeoState = 'idle' | 'locating' | 'denied' | 'unavailable' | 'unsupported';

const GEO_OPTIONS: PositionOptions = { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 };
const COORD_DIGITS = 5;
const APPLY_EPS = 1e-6;

const FILE_PROBLEM_KEY: Record<PhotoFileProblem, MessageKey> = {
  type: 'photo.file.type',
  size: 'photo.file.size',
  empty: 'photo.file.empty',
};

const GEO_ERROR_KEY: Partial<Record<GeoState, MessageKey>> = {
  denied: 'photo.geo.denied',
  unavailable: 'photo.geo.unavailable',
  unsupported: 'photo.geo.unsupported',
};

/** "30 с" / "2 мин" / "5 ч", rounded up: the user should not come back too early. */
function retryAfterText(seconds: number, t: (key: MessageKey, vars?: Record<string, string | number>) => string): string {
  if (seconds < 60) return t('photo.retryAfter.s', { n: Math.max(1, Math.ceil(seconds)) });
  if (seconds < 3600) return t('photo.retryAfter.min', { n: Math.ceil(seconds / 60) });
  return t('photo.retryAfter.h', { n: Math.ceil(seconds / 3600) });
}

const samePoint = (a: LonLat | null, b: LonLat | null) => a === b || (a !== null && b !== null && a[0] === b[0] && a[1] === b[1]);

function usePreviewUrl(file: File | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setUrl(null);
      return undefined;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

export default function PhotoPanel(props: PhotoPanelProps) {
  const { id, dataset, clog, point, picking, mobile, onPickStart, onPickCancel, onPoint, onPin, onApply, onApplyElsewhere, areaTitle, onUndo, onClose } = props;
  const apiUrl = props.apiUrl === undefined ? PHOTO_API_URL : props.apiUrl;
  const { t, lang } = useI18n();
  const { graph } = dataset;
  const touch = useMediaQuery('(pointer: coarse)');
  const reducedMotion = useReducedMotion();
  const headingId = useId();
  const consentId = useId();
  const submitHintId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pickInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const alive = useRef(true);

  const [file, setFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState<PhotoFileProblem | null>(null);
  const [consent, setConsent] = useState(false);
  const [check, setCheck] = useState<Check>({ status: 'idle' });
  const [geo, setGeo] = useState<GeoState>('idle');
  const preview = usePreviewUrl(file);
  const others = useOtherOutlines(dataset.area, dataset.isMock);
  const ctx = useMemo<PlaceContext>(() => ({ area: dataset.area, graph, outline: dataset.outline, others }), [dataset.area, graph, dataset.outline, others]);

  useEffect(() => {
    alive.current = true;
    headingRef.current?.focus();
    return () => {
      alive.current = false;
      abortRef.current?.abort();
    };
  }, []);

  // An answer arrived (verdict, error or the manual estimate): bring it into view; a verdict
  // also takes focus, so a screen reader starts reading there.
  useEffect(() => {
    if (check.status !== 'done' && check.status !== 'error') return;
    const answer = answerRef.current;
    if (!answer) return;
    answer.querySelector<HTMLElement>('[data-focus-target]')?.focus({ preventScroll: true });
    answer.scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [check, reducedMotion]);

  // --- what is shown -----------------------------------------------------------------
  const analysis = check.status === 'done' ? check.analysis : null;
  const aiOff = apiUrl === null || (check.status === 'error' && MANUAL_FALLBACK.has(check.error));
  const needsManualK = analysis !== null && analysis.verdict !== 'not_aryk' && analysis.k_clog === null;
  // the AI is out for today: the error says so, and the manual estimate is right under it
  const dailyLimit = check.status === 'error' && check.error === 'daily_limit';
  const manual = file !== null && (aiOff || needsManualK || dailyLimit);

  const place = useMemo<PhotoPlace>(() => {
    if (check.status === 'done' && samePoint(check.at, point)) return placeFromAnalysis(ctx, check.analysis.location, point);
    return locatePlace(ctx, point);
  }, [check, point, ctx]);

  // The marker: a draft until there is an answer (AI or manual), then where it belongs.
  const answered = analysis !== null || manual;
  const pinKind: PhotoPinKind = !answered || place.kind === 'none' ? 'draft' : place.kind;
  const otherTitle = place.kind === 'other' ? areaTitle(place.area) : '';
  const pinCaption =
    pinKind === 'city' ? t(analysis ? 'photo.place.city' : 'photo.place.cityManual') : pinKind === 'other' ? t('photo.place.otherPin', { area: otherTitle }) : null;
  useEffect(() => {
    onPin({ kind: pinKind, caption: pinCaption });
  }, [onPin, pinKind, pinCaption]);

  // --- handlers ----------------------------------------------------------------------
  const cancelRequest = () => {
    abortRef.current?.abort();
    abortRef.current = null;
  };

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const next = e.target.files?.[0];
    e.target.value = ''; // the same file can be chosen again
    if (!next) return;
    cancelRequest();
    setCheck({ status: 'idle' });
    const problem = checkPhotoFile(next);
    setFileProblem(problem);
    setFile(problem ? null : next);
  };

  const locate = () => {
    if (!('geolocation' in navigator)) {
      setGeo('unsupported');
      return;
    }
    setGeo('locating');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!alive.current) return;
        setGeo('idle');
        onPoint([pos.coords.longitude, pos.coords.latitude]);
      },
      (err) => {
        if (!alive.current) return;
        setGeo(err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable');
      },
      GEO_OPTIONS,
    );
  };

  const submit = async () => {
    if (!file || !consent || apiUrl === null) return;
    cancelRequest();
    const controller = new AbortController();
    abortRef.current = controller;
    const at = point;
    setCheck({ status: 'loading' });
    const outcome = await analyzePhoto({ apiUrl, photo: file, at, signal: controller.signal });
    if (!alive.current || controller.signal.aborted) return;
    abortRef.current = null;
    if (outcome.ok) setCheck({ status: 'done', analysis: outcome.analysis, at });
    else if (outcome.error === 'aborted') setCheck({ status: 'idle' });
    else setCheck({ status: 'error', error: outcome.error, code: outcome.status, retryAfterS: outcome.retryAfterS });
  };

  const cancel = () => {
    cancelRequest();
    setCheck({ status: 'idle' });
  };

  const reset = () => {
    cancelRequest();
    setCheck({ status: 'idle' });
    setFile(null);
    setFileProblem(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    if (picking) onPickCancel();
    else onClose();
  };

  // --- pieces --------------------------------------------------------------------------
  const size = file ? fileSizeParts(file.size) : null;
  const loading = check.status === 'loading';
  const canSubmit = file !== null && consent && !loading;
  const street = place.kind === 'area' ? arykStreet(graph, place.edgeId, lang) : '';
  const isApplied = (k: number) => place.kind === 'area' && Math.abs((clog[place.edgeId] ?? Number.NaN) - k) < APPLY_EPS;

  const applyBlock = (k: number | null) => (
    <PlaceOutcome
      place={place}
      k={k}
      street={street}
      applied={k !== null && isApplied(k)}
      cityText={t(analysis ? 'photo.place.city' : 'photo.place.cityManual')}
      otherTitle={otherTitle}
      onApply={() => {
        if (k === null) return;
        if (place.kind === 'area') onApply(place.edgeId, k, place.at);
        else if (place.kind === 'other') onApplyElsewhere(place.area, place.edgeId, k, place.at);
      }}
      onUndo={() => place.kind === 'area' && onUndo(place.edgeId)}
    />
  );

  return (
    <section
      id={id}
      className={`photo-panel ${mobile ? 'is-mobile' : ''}`}
      role="dialog"
      aria-modal="false"
      aria-labelledby={headingId}
      onKeyDown={onKeyDown}
      data-testid="photo-panel"
    >
      <header className="photo-panel__head">
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className="photo-panel__title">
          <Camera size={20} strokeWidth={1.75} aria-hidden="true" />
          {t('photo.title')}
        </h2>
        <button type="button" className="btn-icon btn-icon--sm" aria-label={t('photo.close')} onClick={onClose} data-testid="photo-close">
          <X size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </header>
      <div className="photo-panel__body">
        <p className="photo-panel__intro">{t('photo.intro')}</p>

        {/* 1. photo ----------------------------------------------------------------------- */}
        <section className="photo-step" aria-label={t('photo.step.photo')}>
          <h3 className="label">{t('photo.step.photo')}</h3>
          <input
            ref={pickInput}
            type="file"
            accept={PHOTO_ACCEPT}
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={onFile}
            data-testid="photo-file"
          />
          <input
            ref={cameraInput}
            type="file"
            accept={PHOTO_ACCEPT}
            capture="environment"
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={onFile}
            data-testid="photo-camera"
          />
          {file && preview ? (
            <figure className="photo-preview">
              <img src={preview} alt={t('photo.preview')} className="photo-preview__img" data-testid="photo-preview" />
              <figcaption className="photo-preview__meta">
                <span className="photo-preview__name">{file.name}</span>
                {size && <span className="num">{t(size.unit === 'mb' ? 'photo.size.mb' : 'photo.size.kb', { size: fmtNum(size.value, size.digits) })}</span>}
              </figcaption>
            </figure>
          ) : null}
          <div className="photo-actions">
            {touch && (
              <button type="button" className="btn btn-secondary" onClick={() => cameraInput.current?.click()} disabled={loading} data-testid="photo-camera-button">
                <Camera size={16} strokeWidth={1.75} aria-hidden="true" />
                {t('photo.camera')}
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => pickInput.current?.click()} disabled={loading} data-testid="photo-pick">
              <ImagePlus size={16} strokeWidth={1.75} aria-hidden="true" />
              {t(file ? 'photo.replace' : 'photo.pick')}
            </button>
          </div>
          {!file && <p className="photo-hint">{t('photo.formats')}</p>}
          {fileProblem && (
            <p className="form-error" role="alert" data-testid="photo-file-error">
              <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
              {t(FILE_PROBLEM_KEY[fileProblem])}
            </p>
          )}
        </section>

        {/* 2. place ----------------------------------------------------------------------- */}
        <section className="photo-step" aria-label={t('photo.step.place')}>
          <h3 className="label">
            {t('photo.step.place')} <span className="photo-step__optional">· {t('photo.place.optional')}</span>
          </h3>
          {picking ? (
            <div className="photo-picking" role="status" data-testid="photo-picking">
              <MapPin size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('photo.place.picking')}</span>
              <button type="button" className="btn-ghost" onClick={onPickCancel}>
                {t('photo.place.cancel')}
              </button>
            </div>
          ) : (
            <div className="photo-actions">
              <button type="button" className="btn btn-secondary" onClick={onPickStart} disabled={loading} data-testid="photo-place-map">
                <MapPin size={16} strokeWidth={1.75} aria-hidden="true" />
                {t('photo.place.map')}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={locate}
                disabled={loading || geo === 'locating'}
                aria-busy={geo === 'locating' || undefined}
                data-testid="photo-place-geo"
              >
                {geo === 'locating' ? (
                  <LoaderCircle size={16} strokeWidth={1.75} className="spin" aria-hidden="true" />
                ) : (
                  <LocateFixed size={16} strokeWidth={1.75} aria-hidden="true" />
                )}
                {t('photo.place.geo')}
              </button>
            </div>
          )}
          {point ? (
            <p className="photo-point num" data-testid="photo-point">
              {t('photo.place.point', { lat: fmtNum(point[1], COORD_DIGITS), lon: fmtNum(point[0], COORD_DIGITS) })}
              <button type="button" className="btn-ghost" onClick={() => onPoint(null)} disabled={loading}>
                {t('photo.place.clear')}
              </button>
            </p>
          ) : (
            <p className="photo-hint">
              {geo === 'locating' ? t('photo.place.locating') : `${t('photo.place.geoNote')} ${t('photo.place.why')}`}
            </p>
          )}
          {GEO_ERROR_KEY[geo] && (
            <p className="form-error" role="alert" data-testid="photo-geo-error">
              <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
              {t(GEO_ERROR_KEY[geo] as MessageKey)}
            </p>
          )}
        </section>

        {/* 3. consent and check (only with a backend) --------------------------------------- */}
        {apiUrl !== null && !aiOff && (
          <section className="photo-step">
            <div className="checkbox">
              <input
                id={consentId}
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                disabled={loading}
                required
                data-testid="photo-consent"
              />
              <label htmlFor={consentId}>{t('photo.consent')}</label>
            </div>
            {loading ? (
              <div className="photo-loading" role="status" data-testid="photo-loading">
                <LoaderCircle size={20} strokeWidth={1.75} className="spin" aria-hidden="true" />
                <div className="photo-loading__text">
                  <span>{t('photo.loading')}</span>
                  <span className="photo-hint">{t('photo.loading.hint')}</span>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={cancel} data-testid="photo-cancel">
                  {t('photo.cancel')}
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary btn-lg photo-submit"
                  onClick={() => void submit()}
                  disabled={!canSubmit}
                  aria-describedby={canSubmit ? undefined : submitHintId}
                  data-testid="photo-submit"
                >
                  {t('photo.submit')}
                </button>
                {!canSubmit && (
                  <p id={submitHintId} className="photo-hint">
                    {t(file ? 'photo.submit.needsConsent' : 'photo.submit.needs')}
                  </p>
                )}
              </>
            )}
          </section>
        )}

        {/* 4. answer --------------------------------------------------------------------------- */}
        <div ref={answerRef} className="photo-answer" aria-live="polite" data-testid="photo-answer">
          {check.status === 'error' && !MANUAL_FALLBACK.has(check.error) && (
            <div className="photo-error" role="alert" data-testid="photo-error">
              <p className="form-error">
                <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
                {t(`photo.error.${check.error}` as MessageKey, { status: check.code ?? '—' })}
              </p>
              {check.retryAfterS !== undefined && (
                <p className="photo-hint num" data-testid="photo-retry-after">
                  {t('photo.retryAfter', { time: retryAfterText(check.retryAfterS, t) })}
                </p>
              )}
            </div>
          )}

          {analysis && (
            <VerdictCard analysis={analysis}>
              {analysis.verdict === 'not_aryk' ? null : analysis.k_clog !== null ? applyBlock(analysis.k_clog) : <p className="photo-hint">{t('photo.noKclog')}</p>}
            </VerdictCard>
          )}

          {manual && (
            <ManualEstimate
              notice={
                apiUrl === null ? (
                  <p className="photo-notice" data-testid="photo-no-server">
                    {t('photo.noServer')}
                  </p>
                ) : aiOff ? (
                  <div className="photo-notice" data-testid="photo-unavailable">
                    <p className="photo-notice__title">{t('photo.error.unavailable')}</p>
                    <p>{t('photo.error.unavailable.hint')}</p>
                  </div>
                ) : null
              }
              renderOutcome={applyBlock}
            />
          )}

          {(analysis || manual) && (
            <button type="button" className="btn-ghost photo-again" onClick={reset} data-testid="photo-again">
              <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
              {t('photo.again')}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/** Outlines of the other built areas (small files), for placing a point that is not in this one. */
function useOtherOutlines(area: string, mock: boolean): ReadonlyMap<string, AreaOutline> {
  const [outlines, setOutlines] = useState<ReadonlyMap<string, AreaOutline>>(() => new Map());
  useEffect(() => {
    if (mock) return undefined;
    let cancelled = false;
    const ids = AREA_IDS.filter((id) => id !== area);
    Promise.all(ids.map((id) => loadOutline(id).then((o) => [id, o] as const)))
      .then((list) => !cancelled && setOutlines(new Map(list)))
      // without them a point in another area reads as "city": a signal, never a wrong apply
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [area, mock]);
  return outlines;
}

interface PlaceOutcomeProps {
  place: PhotoPlace;
  k: number | null;
  street: string;
  applied: boolean;
  cityText: string;
  otherTitle: string;
  onApply: () => void;
  onUndo: () => void;
}

/** What the photo means for the model at its place: apply (here or in its area), a signal (city) or a hint. */
function PlaceOutcome({ place, k, street, applied, cityText, otherTitle, onApply, onUndo }: PlaceOutcomeProps) {
  const { t } = useI18n();
  // "apply" and "undo" replace each other: keep keyboard focus on the one that appears
  const toggled = useRef(false);
  const actionRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    actionRef.current?.focus();
  }, [applied]);
  if (place.kind === 'none') return <p className="photo-hint">{t('photo.place.none')}</p>;
  if (place.kind === 'city') {
    return (
      <p className="photo-signal" data-testid="photo-city">
        <MapPin size={16} strokeWidth={1.75} aria-hidden="true" />
        {cityText}
      </p>
    );
  }
  const pct = k === null ? '' : fmtNum(k * 100);
  if (place.kind === 'other') {
    return (
      <div className="photo-apply" data-testid="photo-other">
        <p className="photo-apply__where">
          <span>{t('photo.place.other', { area: otherTitle })}</span>
        </p>
        <button type="button" className="btn btn-primary" onClick={onApply} disabled={k === null} data-testid="photo-apply-elsewhere">
          {k === null ? t('photo.applyElsewhere', { area: otherTitle }) : `${t('photo.applyElsewhere', { area: otherTitle })} · ${withUnit(pct, t('unit.pct'))}`}
        </button>
      </div>
    );
  }
  return (
    <div className="photo-apply" data-testid="photo-area">
      <p className="photo-apply__where">
        <span>{t('photo.place.pilot', { street })}</span>
        {place.distanceM !== null && <span className="photo-hint num">{t('photo.place.distance', { distance: fmtNum(place.distanceM) })}</span>}
      </p>
      {applied ? (
        <>
          <p className="photo-apply__done" data-testid="photo-applied">
            {t('photo.applied', { pct })}
          </p>
          <button
            ref={actionRef}
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              toggled.current = true;
              onUndo();
            }}
            data-testid="photo-undo"
          >
            <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
            {t('photo.undo')}
          </button>
        </>
      ) : (
        <button
          ref={actionRef}
          type="button"
          className="btn btn-primary"
          onClick={() => {
            toggled.current = true;
            onApply();
          }}
          disabled={k === null}
          data-testid="photo-apply"
        >
          {k === null ? t('photo.apply') : `${t('photo.apply')} · ${withUnit(pct, t('unit.pct'))}`}
        </button>
      )}
    </div>
  );
}
