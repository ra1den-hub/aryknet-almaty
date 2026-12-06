import { FlaskConical, WifiOff } from 'lucide-react';
import { useI18n } from '../i18n/i18n';
import { Link } from '../lib/router';
import { LangSwitch } from './LangSwitch';
import { PhotoStub } from './StageTwoStubs';

interface TopBarProps {
  offline: boolean;
  mock: boolean;
  compact: boolean;
}

export function TopBar({ offline, mock, compact }: TopBarProps) {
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
      {offline && (
        <span className="status-badge" title={t('map.offline.title')} data-testid="offline-badge">
          <WifiOff size={14} strokeWidth={1.75} aria-hidden="true" />
          {t('map.offline')}
        </span>
      )}
      {!compact && <PhotoStub />}
      <LangSwitch />
    </header>
  );
}
