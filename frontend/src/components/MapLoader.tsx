import { useState } from 'react';
import { useI18n } from '../i18n/i18n';

/** One run of the water line across its track. */
const FLOW_MS = 1600;

interface MapLoaderProps {
  /** First frame drawn: fade out and stop blocking the map. */
  done: boolean;
  /** "Загружаем район: Алмалинский район…" after a switch; the generic line otherwise. */
  text?: string;
}

/**
 * Stand-in for the map until its first frame: a thin line of water and one line of text, centred in
 * the free map area. It also covers the map, so nothing on it can be clicked before it is drawn.
 * The phase follows the page clock, so the shell → page remount does not restart the line.
 */
export function MapLoader({ done, text }: MapLoaderProps) {
  const { t } = useI18n();
  const [phase] = useState(() => Math.round(performance.now() % FLOW_MS));
  return (
    <div className={`map-loader ${done ? 'is-done' : ''}`} data-testid="map-loader" aria-hidden={done}>
      <div className="map-loader__body" role="status">
        <span className="map-loader__track" aria-hidden="true">
          <span className="map-loader__flow" style={{ animationDuration: `${FLOW_MS}ms`, animationDelay: `-${phase}ms` }} />
        </span>
        <span className="map-loader__text">{text ?? t('map.loadingArea')}</span>
      </div>
    </div>
  );
}
