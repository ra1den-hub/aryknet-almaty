import type { Ref } from 'react';
import { FlaskConical } from 'lucide-react';
import { useI18n } from '../i18n/i18n';
import { Link } from '../lib/router';
import { LangSwitch } from './LangSwitch';
import { PhotoButton } from './PhotoButton';

export interface TopBarPhoto {
  expanded: boolean;
  controls: string;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}

interface TopBarProps {
  mock: boolean;
  compact: boolean;
  /** The photo check entry; absent while the page loads (the button is shown inactive). */
  photo?: TopBarPhoto;
}

export function TopBar({ mock, compact, photo }: TopBarProps) {
  const { t } = useI18n();
  return (
    <header className="topbar">
      <Link to="/" className="topbar__brand" aria-label={`${t('brand.name')} — ${t('nav.home')}`}>
        <span className="brand-mark" aria-hidden="true" />
        <span className="topbar__name">{t('brand.name')}</span>
      </Link>
      {!compact && <span className="topbar__area">{t('brand.area')}</span>}
      <div className="topbar__spacer" />
      {mock && (
        <span className="status-badge is-mock" title={t('map.mock.title')} data-testid="mock-badge">
          <FlaskConical size={14} strokeWidth={1.75} aria-hidden="true" />
          {!compact && t('map.mock')}
          {compact && <span className="visually-hidden">{t('map.mock')}</span>}
        </span>
      )}
      <PhotoButton
        variant={compact ? 'icon' : 'bar'}
        expanded={photo?.expanded ?? false}
        controls={photo?.controls}
        onClick={photo?.onClick}
        buttonRef={photo?.buttonRef}
      />
      <LangSwitch />
    </header>
  );
}
