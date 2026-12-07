/**
 * "Куда ушла вода" (DESIGN.md §10.3): the runoff split of an area with outlets — rivers, assumed
 * street drains, the boundary, the street. The assumption is shown three ways: hatched segment,
 * dashed swatch, the "ДОПУЩЕНИЕ" badge; above 50 % a plain-text caveat follows the bar.
 */
import { useId } from 'react';
import { Info } from 'lucide-react';
import type { DrainBreakdown } from '../engine/types';
import { useI18n, type MessageKey } from '../i18n/i18n';
import { useCountUp } from '../hooks/useCountUp';
import { useReducedMotion } from '../hooks/useMediaQuery';
import { fmtNum } from '../lib/format';
import { TINY_SHARE, wholePercents } from '../lib/shares';
import { AssumedBadge } from './AssumedBadge';

const COUNT_MS = 900;
/** Above this share of the assumed drains the caveat line is shown. */
const ASSUMED_CAVEAT_SHARE = 0.5;

type Part = 'river' | 'collector' | 'boundary' | 'street';
/** Fixed order: the bar, the rows and the legend read the same way. */
const PARTS: readonly Part[] = ['river', 'collector', 'boundary', 'street'];
const LABEL: Record<Part, MessageKey> = {
  river: 'drain.river',
  collector: 'drain.collector',
  boundary: 'drain.boundary',
  street: 'drain.street',
};

function Volume({ value, flood }: { value: number; flood: boolean }) {
  const { t } = useI18n();
  const reduced = useReducedMotion();
  const shown = useCountUp(value, reduced ? 0 : COUNT_MS);
  return (
    <dd className={`drain-row__volume num ${flood && value > 0.5 ? 'is-flood' : ''}`}>
      {fmtNum(shown)}
      <span className="unit">{t('unit.m3')}</span>
    </dd>
  );
}

interface RunoffBreakdownProps {
  breakdown: DrainBreakdown;
  pending: boolean;
}

export function RunoffBreakdown({ breakdown, pending }: RunoffBreakdownProps) {
  const { t } = useI18n();
  const titleId = useId();
  const badgeHintId = useId();
  const volumes = PARTS.map((p) => breakdown.m3[p]);
  const pcts = wholePercents(volumes);
  const pctText = (i: number) => {
    const share = breakdown.share[PARTS[i] as Part];
    if (share > 0 && share < TINY_SHARE) return t('drain.tiny');
    return `${pcts[i] ?? 0}${' '}%`;
  };
  const ariaParts = PARTS.map((p, i) => t('drain.aria.part', { part: t(p === 'collector' ? 'drain.collector.aria' : LABEL[p]), pct: pctText(i) })).join(', ');
  const assumedShare = breakdown.share.collector;

  return (
    <div className={`drain-split ${pending ? 'is-pending' : ''}`} aria-labelledby={titleId} role="group" data-testid="drain-split">
      <p id={titleId} className="drain-split__title">
        {t('drain.title')}
      </p>
      <div className="drain-split__bar" role="img" aria-label={t('drain.aria', { parts: ariaParts })}>
        {PARTS.map((p, i) =>
          (volumes[i] ?? 0) > 0 ? <span key={p} className={`drain-split__seg is-${p}`} style={{ flexGrow: volumes[i] }} data-testid={`drain-seg-${p}`} /> : null,
        )}
      </div>
      {/* the caveat sits right under the bar: on a low panel it must not be the line that gets cut off */}
      {assumedShare > ASSUMED_CAVEAT_SHARE && (
        <p className="drain-split__caveat" data-testid="drain-caveat">
          <Info size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>
            {t('drain.caveat.before')}
            <span className="drain-split__caveat-num num">{fmtNum(assumedShare * 100)}{' '}%</span>
            {t('drain.caveat.after')}
          </span>
        </p>
      )}
      <dl className="drain-split__rows">
        {PARTS.map((p, i) => (
          <div key={p} className="drain-row" data-testid={`drain-row-${p}`}>
            <dt className="drain-row__label">
              <span className={`drain-swatch is-${p}`} aria-hidden="true" />
              <span className="drain-row__text">
                {t(LABEL[p])}
                {p === 'collector' && (
                  <>
                    {' '}
                    <AssumedBadge describedBy={badgeHintId} />
                  </>
                )}
              </span>
            </dt>
            <Volume value={volumes[i] ?? 0} flood={p === 'street'} />
            <dd className="drain-row__pct num">{pctText(i)}</dd>
          </div>
        ))}
      </dl>
      <p id={badgeHintId} className="visually-hidden">
        {t('assumed.title')}
      </p>
    </div>
  );
}
