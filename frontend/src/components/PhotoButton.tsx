/** Entry to the photo check: top bar (full or icon-only) and a row in the mobile "Советы" tab. */
import type { Ref } from 'react';
import { Camera } from 'lucide-react';
import { useI18n } from '../i18n/i18n';

/** Starts downloading the panel's chunk when the pointer or focus reaches the button. */
const warmPanel = () => {
  import('../photo/PhotoPanel').catch(() => undefined);
};

interface PhotoButtonProps {
  variant: 'bar' | 'icon' | 'row';
  expanded: boolean;
  controls?: string;
  /** Absent while the page is still loading (map shell): the button is shown but inactive. */
  onClick?: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}

export function PhotoButton({ variant, expanded, controls, onClick, buttonRef }: PhotoButtonProps) {
  const { t } = useI18n();
  const label = t('photo.open');
  const className = variant === 'row' ? 'btn btn-secondary photo-open photo-open--row' : variant === 'icon' ? 'btn-icon btn-icon--bar' : 'btn btn-secondary photo-open';
  return (
    <button
      ref={buttonRef}
      type="button"
      className={className}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      aria-label={variant === 'icon' ? label : undefined}
      title={variant === 'icon' ? label : undefined}
      onClick={onClick}
      onPointerEnter={warmPanel}
      onFocus={warmPanel}
      disabled={!onClick}
      data-testid={variant === 'row' ? 'photo-open-row' : 'photo-open'}
    >
      <Camera size={variant === 'row' ? 20 : 16} strokeWidth={1.75} aria-hidden="true" />
      {variant !== 'icon' && <span>{label}</span>}
    </button>
  );
}
