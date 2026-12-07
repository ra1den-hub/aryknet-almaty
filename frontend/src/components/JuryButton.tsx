import { Play, Square } from 'lucide-react';
import { useI18n } from '../i18n/i18n';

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
