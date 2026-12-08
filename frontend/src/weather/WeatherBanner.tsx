/**
 * "Сейчас в Алматы": real weather above the model (Open-Meteo). Two modes:
 * - live: the banner is open and says what the weather is; for rain, "Показать на модели" puts it into the model;
 * - simulator: the user left real time (button, or after "Показать на модели"); the banner folds into one line
 *   that brings it back.
 * Hidden entirely while the weather is unknown or Open-Meteo fails.
 */
import { CloudRain, Snowflake, Sun, Droplets, SlidersHorizontal, Radio } from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n/i18n';
import { fmtNum } from '../lib/format';
import { modelRain, realTimeRain, type WeatherState } from './openMeteo';
import './weather.css';

export type WeatherMode = 'live' | 'sim';

interface Props {
  weather: WeatherState | null;
  mode: WeatherMode;
  onMode: (mode: WeatherMode) => void;
  /** "Показать на модели": the real rain as the model's rain (mm/h). */
  onShowRain: (mmH: number) => void;
  disabled?: boolean;
  /** Show the one-line chip whatever the mode (the jury scenario keeps the panel as it was). */
  compact?: boolean;
}

const ICON = { rain: CloudRain, melt: Droplets, frost: Snowflake, dry: Sun } as const;

/** Rates under 10 mm/h keep one decimal: 0,4 mm/h is not "0". */
const rate = (mmH: number) => fmtNum(mmH, mmH < 10 ? 1 : 0);
const temp = (c: number) => `${c > 0 ? '+' : c < 0 ? '−' : ''}${fmtNum(Math.abs(c), Math.abs(c) < 10 ? 1 : 0)}`;

export function WeatherBanner({ weather, mode, onMode, onShowRain, disabled = false, compact = false }: Props) {
  const { t } = useI18n();
  if (!weather) return null;
  const Icon = ICON[weather.kind];
  const tempText = t('weather.temp', { t: temp(weather.w.tempC) });
  const headline = headlineOf(weather, t);

  if (mode === 'sim' || compact) {
    return (
      <button
        type="button"
        className={`weather-chip is-${weather.kind}`}
        onClick={() => onMode('live')}
        disabled={disabled}
        aria-label={`${t('weather.backToLive')}: ${headline}, ${tempText}`}
        data-testid="weather-chip"
        data-kind={weather.kind}
      >
        <Radio size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="weather-chip__text">
          {t('weather.chip')} · {tempText}, {headline}
        </span>
      </button>
    );
  }

  return (
    <section className={`weather-banner is-${weather.kind}`} aria-labelledby="weather-title" data-testid="weather-banner" data-kind={weather.kind}>
      <header className="weather-banner__head">
        <span className="weather-banner__live" aria-hidden="true" />
        <h2 id="weather-title" className="weather-banner__title">
          {t('weather.title')}
        </h2>
        <span className="weather-banner__temp num">{tempText}</span>
      </header>
      <p className="weather-banner__state" data-testid="weather-state">
        <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
        <span>{headline}</span>
      </p>
      <p className="weather-banner__detail num">
        {detailOf(weather, t)} · <span title={t('weather.source')}>{t('weather.sourceShort')}</span>
      </p>
      {weather.kind === 'melt' && <p className="weather-banner__note">{t('weather.melt.note')}</p>}
      <p className="weather-banner__model num" data-testid="weather-live-model">
        {t('weather.liveModel', { rain: realTimeRain(weather) })}
      </p>
      <div className="weather-banner__actions">
        {weather.kind === 'rain' && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              onShowRain(modelRain(weather.mmH));
              onMode('sim');
            }}
            disabled={disabled}
            data-testid="weather-show"
          >
            {t('weather.show', { rain: modelRain(weather.mmH) })}
          </button>
        )}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onMode('sim')} disabled={disabled} data-testid="weather-to-sim">
          <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
          {t('weather.toSim')}
        </button>
      </div>
    </section>
  );
}

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

function headlineOf(w: WeatherState, t: Translate): string {
  switch (w.kind) {
    case 'rain':
      return t(w.now ? 'weather.rain.now' : 'weather.rain.expected', { rate: rate(w.mmH) });
    case 'melt':
      return t('weather.melt', { lo: rate(w.mmH[0]), hi: rate(w.mmH[1]) });
    case 'frost':
      return t('weather.frost');
    default:
      return t('weather.dry');
  }
}

function detailOf(w: WeatherState, t: Translate): string {
  const parts: string[] = [];
  if (w.kind === 'rain' && w.at) parts.push(t('weather.rain.peakAt', { at: w.at }));
  if (w.kind === 'melt') parts.push(t('weather.melt.day', { lo: fmtNum(w.mmDay[0], 0), hi: fmtNum(w.mmDay[1], 0) }));
  parts.push(w.w.precip24Mm >= 0.1 ? t('weather.precip24', { mm: rate(w.w.precip24Mm) }) : t('weather.precip24.none'));
  if (w.w.snow24Cm >= 0.1) parts.push(t('weather.snow24', { cm: rate(w.w.snow24Cm) }));
  if (w.w.snowNowCmH >= 0.1) parts.push(t('weather.snowNow'));
  if (w.w.snowDepthM > 0) parts.push(t('weather.snowDepth', { cm: fmtNum(w.w.snowDepthM * 100, 0) }));
  return parts.join(' · ');
}
