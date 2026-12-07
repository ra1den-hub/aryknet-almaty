import { useEffect, useId, useMemo, useRef, type CSSProperties } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { EdgeResult, EngineAryk } from '../engine/types';
import { useI18n, type MessageKey } from '../i18n/i18n';
import { fmtM3s, fmtNum, fmtPct, withUnit } from '../lib/format';
import { CLOG_PRESETS, CLOG_RANGE } from '../state/simState';
import { Segmented } from './Segmented';
import { RangeField } from './RangeField';
import { LOAD_LEVEL, loadColorAt, readMapTokens } from '../map/mapTokens';

const LOAD_SCALE_MAX = 1.5;

type LoadStatus = 'dry' | 'normal' | 'high' | 'limit' | 'over';

export function loadStatus(load: number, flow: number): LoadStatus {
  if (flow <= 0 && load < 1) return 'dry';
  if (load >= LOAD_LEVEL.over) return 'over';
  if (load >= LOAD_LEVEL.limit) return 'limit';
  if (load >= LOAD_LEVEL.high) return 'high';
  return 'normal';
}

const STATUS_KEY: Record<LoadStatus, MessageKey> = {
  dry: 'card.status.dry',
  normal: 'card.status.normal',
  high: 'card.status.high',
  limit: 'card.status.limit',
  over: 'card.status.over',
};

/** k_clog slider fill by value (DESIGN.md §5.3). */
const clogFill = (k: number) => (k > 0.6 ? 'var(--road)' : k >= 0.3 ? 'var(--warn)' : 'var(--water)');

interface SegmentCardProps {
  aryk: EngineAryk;
  edge: EdgeResult | undefined;
  /** Clog the user set (or the edge's own k_clog). */
  kClog: number;
  onClog: (k: number) => void;
  onReset: () => void;
  onClose?: () => void;
  disabled?: boolean;
  /** Focus the heading when the card opens (desktop). */
  autoFocus?: boolean;
}

export function SegmentCard({ aryk, edge, kClog, onClog, onReset, onClose, disabled, autoFocus = true }: SegmentCardProps) {
  const { t, lang } = useI18n();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const hintIds = { cbase: useId(), creal: useId(), kclog: useId() };

  useEffect(() => {
    if (autoFocus) headingRef.current?.focus();
  }, [aryk.id, autoFocus]);

  const load = edge?.load ?? 0;
  const flow = edge?.flow_lps ?? 0;
  const status = loadStatus(load, flow);
  const street = lang === 'kk' ? aryk.street_kk : aryk.street;
  const changed = Math.abs(kClog - aryk.k_clog) > 1e-9;
  const preset = CLOG_PRESETS.find((p) => Math.abs(p - kClog) < 1e-9) ?? null;
  const barPct = (Math.min(load, LOAD_SCALE_MAX) / LOAD_SCALE_MAX) * 100;
  const tokens = useMemo(() => readMapTokens(), []);
  // the very colour this edge has on the map (one set of stops for both)
  const loadStyle = status === 'dry' ? undefined : ({ '--load-color': loadColorAt(load, tokens) } as CSSProperties);

  return (
    <section className={`card status-${status}`} style={loadStyle} role="region" aria-labelledby={headingId} data-testid="segment-card">
      <header className="card__head">
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className="card__title">
          {t('card.title', { street, id: aryk.id })}
        </h2>
        {onClose && (
          <button type="button" className="btn-icon btn-icon--sm" aria-label={t('card.close')} onClick={onClose} data-testid="card-close">
            <X size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </header>
      <p className="card__meta">
        <span className={`badge ${aryk.source === 'osm' ? 'badge--osm' : 'badge--assumed'}`}>
          {t(aryk.source === 'osm' ? 'card.source.osm' : 'card.source.generated')}
        </span>
        <span>{t('card.width', { width: t(`width.${aryk.width_class}` as MessageKey) })}</span>
      </p>

      <div className="card__section">
        <div className="card__load-head">
          <span className="label">{t('card.load')}</span>
          <span className="card__load num" data-testid="card-load">
            {withUnit(fmtPct(load), t('unit.pct'))}
          </span>
        </div>
        <div className="loadbar" aria-hidden="true">
          <span className="loadbar__fill" style={{ width: `${barPct}%` }} />
          <span className="loadbar__mark" style={{ left: `${(1 / LOAD_SCALE_MAX) * 100}%` }} />
        </div>
        <p className="card__status" data-testid="card-status">
          {t(STATUS_KEY[status])}
        </p>
      </div>

      <div className="card__section stack-12">
        <div className="card__clog-head">
          <span className="label">{t('card.clog')}</span>
          {changed && (
            <button type="button" className="btn-ghost btn-ghost--inline" onClick={onReset} disabled={disabled} data-testid="clog-reset">
              <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
              {t('card.reset')}
            </button>
          )}
        </div>
        <Segmented
          label={t('card.clog')}
          value={preset}
          onChange={onClog}
          disabled={disabled}
          options={[
            { value: CLOG_PRESETS[0], label: t('card.clog.clean'), testId: 'clog-preset-0' },
            { value: CLOG_PRESETS[1], label: t('card.clog.leaves'), testId: 'clog-preset-50' },
            { value: CLOG_PRESETS[2], label: t('card.clog.blocked'), testId: 'clog-preset-90' },
          ]}
        />
        <RangeField
          label={t('card.clog.slider')}
          value={Math.min(kClog, CLOG_RANGE.max)}
          {...CLOG_RANGE}
          valueText={`${fmtNum(kClog, 2)} · ${withUnit(fmtPct(kClog), t('unit.pct'))}`}
          minText="0"
          maxText={fmtNum(CLOG_RANGE.max, 2)}
          fill={clogFill(kClog)}
          onChange={onClog}
          disabled={disabled}
          testId="clog-slider"
          describedBy={hintIds.kclog}
        />
      </div>
      <dl className="params">
        <div>
          <dt>{t('card.widthLabel')}</dt>
          <dd className="num">{t(`widthM.${aryk.width_class}` as MessageKey)}</dd>
        </div>
        <div>
          <dt>{t('card.type')}</dt>
          <dd>{t(`type.${aryk.type}` as MessageKey)}</dd>
        </div>
        <div>
          <dt title={t('card.cbase.hint')} aria-describedby={hintIds.cbase}>
            {t('card.cbase')}
          </dt>
          <dd className="num">{withUnit(fmtM3s(aryk.base_capacity_lps), t('unit.m3s'))}</dd>
        </div>
        <div>
          <dt title={t('card.creal.hint')} aria-describedby={hintIds.creal}>
            {t('card.creal')}
          </dt>
          <dd className="num">{withUnit(fmtM3s(edge?.capacity_lps ?? 0), t('unit.m3s'))}</dd>
        </div>
        <div>
          <dt>{t('card.flow')}</dt>
          <dd className="num" data-testid="card-flow">
            {withUnit(fmtM3s(flow), t('unit.m3s'))}
          </dd>
        </div>
        <div>
          <dt title={t('card.kclog.hint')} aria-describedby={hintIds.kclog}>
            {t('card.kclog')}
          </dt>
          <dd className="num">{fmtNum(kClog, 2)}</dd>
        </div>
        <div>
          <dt>{t('card.length')}</dt>
          <dd className="num">{withUnit(fmtNum(aryk.length_m), t('unit.m'))}</dd>
        </div>
      </dl>
      <span id={hintIds.cbase} className="visually-hidden">
        {t('card.cbase.hint')}
      </span>
      <span id={hintIds.creal} className="visually-hidden">
        {t('card.creal.hint')}
      </span>
      <span id={hintIds.kclog} className="visually-hidden">
        {t('card.kclog.hint')}
      </span>
    </section>
  );
}
