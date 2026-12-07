/** Human estimate of the clog with the segment card's presets (when the AI is not there). */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Segmented } from '../components/Segmented';
import { useReducedMotion } from '../hooks/useMediaQuery';
import { useI18n } from '../i18n/i18n';
import { revealNearest } from '../lib/reveal';
import { CLOG_PRESETS } from '../state/simState';

interface ManualEstimateProps {
  /** Why the estimate is manual (no server, AI unavailable); null when the AI gave no number. */
  notice: ReactNode;
  /** What the chosen clog means at the photo's place (apply button, signal, hint). */
  renderOutcome: (k: number | null) => ReactNode;
}

export function ManualEstimate({ notice, renderOutcome }: ManualEstimateProps) {
  const { t } = useI18n();
  const labelId = useId();
  const [k, setK] = useState<number | null>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  // A choice was made: the outcome ("Применить", or the signal outside the pilot) comes into the
  // panel's view, without moving it when it is already visible.
  useEffect(() => {
    if (k !== null) revealNearest(outcomeRef.current, reducedMotionRef.current);
  }, [k]);

  return (
    <section className="photo-manual" aria-labelledby={labelId} data-testid="photo-manual">
      {notice}
      <div className="photo-manual__head">
        <h3 id={labelId} className="label">
          {t('photo.manual.title')}
        </h3>
        <span className="badge" data-testid="photo-manual-badge">
          {t('photo.manual.badge')}
        </span>
      </div>
      <p className="photo-hint">{t('photo.manual.hint')}</p>
      <Segmented
        label={t('photo.manual.title')}
        labelledBy={labelId}
        value={k}
        onChange={setK}
        options={[
          { value: CLOG_PRESETS[0], label: t('card.clog.clean'), testId: 'photo-manual-0' },
          { value: CLOG_PRESETS[1], label: t('card.clog.leaves'), testId: 'photo-manual-50' },
          { value: CLOG_PRESETS[2], label: t('card.clog.blocked'), testId: 'photo-manual-90' },
        ]}
      />
      <div ref={outcomeRef} className="photo-manual__outcome">
        {renderOutcome(k)}
      </div>
    </section>
  );
}
