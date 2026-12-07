import { useEffect, useRef } from 'react';
import { Play, Square } from 'lucide-react';
import { useI18n } from '../i18n/i18n';
import { takeFocusRequest } from './AreaSwitcher';

interface JuryButtonProps {
  running: boolean;
  /** Pressed before the map's first frame: starts as soon as the map is drawn. */
  waiting?: boolean;
  progress: number;
  onStart: () => void;
  onStop: () => void;
}

export function JuryButton({ running, waiting = false, progress, onStart, onStop }: JuryButtonProps) {
  const { t } = useI18n();
  const startRef = useRef<HTMLButtonElement>(null);
  // arrived from "Сценарий для жюри — в пилоте": the focus lands here, nothing starts by itself
  useEffect(() => {
    if (takeFocusRequest('jury', true)) startRef.current?.focus();
  }, []);
  if (running) {
    return (
      <button type="button" className="btn-jury is-running" onClick={onStop} data-testid="jury-button">
        <Square size={20} strokeWidth={1.75} aria-hidden="true" />
        <span className="btn-jury__text">{t('jury.stop')}</span>
        <span className="btn-jury__progress" style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      ref={startRef}
      type="button"
      className={`btn-jury ${waiting ? 'is-waiting' : ''}`}
      onClick={onStart}
      data-testid="jury-button"
      aria-keyshortcuts="J"
      aria-busy={waiting || undefined}
    >
      <span className="btn-jury__icon" aria-hidden="true">
        <Play size={20} strokeWidth={1.75} />
      </span>
      <span className="btn-jury__text">{t('jury.start')}</span>
      <span className="btn-jury__time">{t('jury.duration')}</span>
    </button>
  );
}

/**
 * DESIGN.md §10.1: outside the pilot the jury CTA gives way to a secondary button that opens the
 * pilot and puts the focus on the CTA there. No glow, no autostart.
 */
export function JuryElsewhere({ title, onOpen }: { title: string; onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className="btn btn-secondary btn-jury-elsewhere" onClick={onOpen} aria-keyshortcuts="J" data-testid="jury-elsewhere">
      <Play size={16} strokeWidth={1.75} aria-hidden="true" />
      {t('jury.elsewhere', { area: title })}
    </button>
  );
}
