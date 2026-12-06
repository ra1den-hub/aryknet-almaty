import { Pause, Play, SkipForward, X } from 'lucide-react';
import { useI18n } from '../i18n/i18n';

interface JuryCaptionProps {
  step: number;
  total: number;
  text: string;
  paused: boolean;
  onPause: () => void;
  onNext: () => void;
  onExit: () => void;
}

export function JuryCaption({ step, total, text, paused, onPause, onNext, onExit }: JuryCaptionProps) {
  const { t } = useI18n();
  return (
    <div className="caption" data-testid="jury-caption">
      <span className="caption__step num" aria-label={t('jury.step', { n: step, total })}>
        {step}&nbsp;/&nbsp;{total}
      </span>
      <p className="caption__text" aria-live="polite">
        {text}
      </p>
      <div className="caption__controls">
        <button type="button" className="btn-icon btn-icon--sm" aria-label={paused ? t('jury.resume') : t('jury.pause')} aria-keyshortcuts="Space" onClick={onPause}>
          {paused ? <Play size={20} strokeWidth={1.75} aria-hidden="true" /> : <Pause size={20} strokeWidth={1.75} aria-hidden="true" />}
        </button>
        <button type="button" className="btn-icon btn-icon--sm" aria-label={t('jury.next')} aria-keyshortcuts="ArrowRight" onClick={onNext}>
          <SkipForward size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="btn-icon btn-icon--sm" aria-label={t('jury.exit')} aria-keyshortcuts="Escape" onClick={onExit} data-testid="jury-exit">
          <X size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
