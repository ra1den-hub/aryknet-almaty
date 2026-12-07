import { useEffect, useId, useRef, useState } from 'react';
import type { DrainBreakdown, Totals } from '../engine/types';
import { useI18n } from '../i18n/i18n';
import { useCountUp } from '../hooks/useCountUp';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useReducedMotion } from '../hooks/useMediaQuery';
import { fmtNum, withUnit } from '../lib/format';
import { RunoffBreakdown } from './RunoffBreakdown';

const COUNT_MS = 900;
const DELTA_MS = 2400;
const ANNOUNCE_DEBOUNCE_MS = 600;
/** Six digits ("106 158 м³", a whole district) do not fit the stat size in a third of the panel. */
const LONG_NUMBER = 100_000;

interface TotalsPanelProps {
  totals: Totals;
  zones: number;
  pending: boolean;
  hideTitle?: boolean;
  /** Area with outlets (DESIGN.md §10.3): the split replaces the two-part balance bar. */
  breakdown?: DrainBreakdown | null;
}

function Tile({ label, value, accent, testId, delta }: { label: string; value: number; accent: 'neutral' | 'water' | 'flood'; testId: string; delta?: number | null }) {
  const { t } = useI18n();
  const reduced = useReducedMotion();
  const shown = useCountUp(value, reduced ? 0 : COUNT_MS);
  return (
    <div className={`tile is-${accent} ${accent === 'flood' && value > 0.5 ? 'has-value' : ''}`} data-testid={testId}>
      <span className="tile__label">{label}</span>
      <span className="tile__value">
        <span className={`tile__num num ${value >= LONG_NUMBER ? 'is-long' : ''}`}>{fmtNum(shown)}</span>
        <span className="unit">{t('unit.m3')}</span>
      </span>
      {delta ? (
        <span className={`tile__delta num ${delta > 0 ? 'is-up' : 'is-down'}`} aria-hidden="true">
          {withUnit(`${delta > 0 ? '+' : ''}${fmtNum(delta)}`, t('unit.m3'))}
        </span>
      ) : null}
    </div>
  );
}

export function TotalsPanel({ totals, zones, pending, hideTitle, breakdown = null }: TotalsPanelProps) {
  const { t } = useI18n();
  const headingId = useId();
  const [delta, setDelta] = useState<number | null>(null);
  const previous = useRef(totals.ponded_m3);

  useEffect(() => {
    const diff = totals.ponded_m3 - previous.current;
    previous.current = totals.ponded_m3;
    if (Math.abs(diff) < 0.5) return;
    setDelta(diff);
    const id = window.setTimeout(() => setDelta(null), DELTA_MS);
    return () => window.clearTimeout(id);
  }, [totals.ponded_m3]);

  const runoff = totals.runoff_m3;
  const collectorShare = runoff > 0 ? totals.to_collector_m3 / runoff : 1;
  const pondedShare = runoff > 0 ? totals.ponded_m3 / runoff : 0;
  const announcement = useDebouncedValue(t('totals.announce', { ponded: fmtNum(totals.ponded_m3), zones }), ANNOUNCE_DEBOUNCE_MS);

  return (
    <section className="panel-section" aria-labelledby={headingId}>
      <h2 id={headingId} className={`label ${hideTitle ? 'visually-hidden' : ''}`}>
        {t('totals.title')}
      </h2>
      <div className={`tiles ${pending ? 'is-pending' : ''}`}>
        <Tile label={t('totals.runoff')} value={totals.runoff_m3} accent="neutral" testId="total-runoff" />
        <Tile label={t(breakdown ? 'totals.drained' : 'totals.collector')} value={totals.to_collector_m3} accent="water" testId="total-collector" />
        <Tile label={t('totals.ponded')} value={totals.ponded_m3} accent="flood" testId="total-ponded" delta={delta} />
      </div>
      {breakdown ? (
        <RunoffBreakdown breakdown={breakdown} pending={pending} />
      ) : (
        <div className="balance" aria-hidden="true">
          <div className="balance__bar">
            <span className="balance__collector" style={{ flexGrow: collectorShare }} />
            <span className="balance__ponded" style={{ flexGrow: pondedShare }} />
          </div>
          <span className="balance__text num">
            {t('totals.balance', { collector: fmtNum(collectorShare * 100), ponded: fmtNum(pondedShare * 100) })}
          </span>
        </div>
      )}
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </section>
  );
}
