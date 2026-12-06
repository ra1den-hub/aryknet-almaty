import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n/i18n';
import { withUnit } from '../lib/format';
import { DURATION_RANGE, RAIN_RANGE } from '../state/simState';
import { Segmented } from './Segmented';
import { RangeField } from './RangeField';

interface RainPanelProps {
  rain: number;
  duration: number;
  presets: readonly number[];
  onRain: (v: number) => void;
  onDuration: (v: number) => void;
  /** Short screens: section folds into one line (DESIGN.md §3.2). */
  collapsible?: boolean;
  disabled?: boolean;
  /** Mobile sheet has its own tab title. */
  hideTitle?: boolean;
}

const PRESET_HINT: Record<number, MessageKey> = { 10: 'rain.preset.10', 35: 'rain.preset.35', 60: 'rain.preset.60' };

export function RainPanel({ rain, duration, presets, onRain, onDuration, collapsible, disabled, hideTitle }: RainPanelProps) {
  const { t } = useI18n();
  const headingId = useId();
  const presetsId = useId();
  const [open, setOpen] = useState(false);
  const folded = collapsible && !open;
  const mmh = t('unit.mmh');
  const min = t('unit.min');

  return (
    <section className="panel-section" aria-labelledby={headingId}>
      <div className="panel-section__head">
        <h2 id={headingId} className={`label ${hideTitle ? 'visually-hidden' : ''}`}>
          {t('rain.title')}
        </h2>
        {collapsible && (
          <button
            type="button"
            className="btn-ghost btn-ghost--inline"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            aria-label={open ? t('rain.collapse') : t('rain.expand')}
          >
            {folded && <span className="num">{t('rain.summary', { rain, duration })}</span>}
            <ChevronDown size={16} strokeWidth={1.75} className={open ? 'is-flipped' : ''} aria-hidden="true" />
          </button>
        )}
      </div>
      {!folded && (
        <div className="stack-12">
          <span id={presetsId} className="sublabel">
            {t('rain.presets')}
          </span>
          <Segmented
            label={t('rain.presets')}
            labelledBy={presetsId}
            value={presets.includes(rain) ? rain : null}
            onChange={onRain}
            disabled={disabled}
            options={presets.map((p) => ({
              value: p,
              testId: `rain-preset-${p}`,
              ariaLabel: `${withUnit(String(p), mmh)}, ${PRESET_HINT[p] ? t(PRESET_HINT[p]) : ''}`,
              label: (
                <span className="preset">
                  <span className="preset__num num">{p}</span>
                  {PRESET_HINT[p] && <span className="preset__hint">{t(PRESET_HINT[p])}</span>}
                </span>
              ),
            }))}
          />
          <RangeField
            label={t('rain.intensity')}
            value={rain}
            {...RAIN_RANGE}
            valueText={withUnit(String(rain), mmh)}
            minText={String(RAIN_RANGE.min)}
            maxText={withUnit(String(RAIN_RANGE.max), mmh)}
            onChange={onRain}
            disabled={disabled}
            testId="rain-slider"
          />
          <RangeField
            label={t('rain.duration')}
            value={duration}
            {...DURATION_RANGE}
            valueText={withUnit(String(duration), min)}
            minText={String(DURATION_RANGE.min)}
            maxText={withUnit(String(DURATION_RANGE.max), min)}
            onChange={onDuration}
            disabled={disabled}
            testId="duration-slider"
          />
        </div>
      )}
    </section>
  );
}
