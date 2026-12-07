import type { Ref } from 'react';
import { ChevronDown, FlaskConical } from 'lucide-react';
import { useI18n } from '../i18n/i18n';
import { areaTitle, MULTI_AREA } from './AreaSwitcher';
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
  /** Open area; its name replaces the generic "Центр Алматы" when several areas are built. */
  area?: string;
  /** Phones (DESIGN.md §10.1): the area name is a button that opens the switcher in the sheet. */
  onAreaMenu?: () => void;
}

export function TopBar({ mock, compact, photo, area, onAreaMenu }: TopBarProps) {
  const { t, lang } = useI18n();
  const named = MULTI_AREA && area !== undefined;
  const areaName = named ? areaTitle(area, lang, 'topbar') : t('brand.area');
  return (
    <header className="topbar">
      <Link to="/" className="topbar__brand" aria-label={`${t('brand.name')} — ${t('nav.home')}`}>
        <span className="brand-mark" aria-hidden="true" />
        {/* phones with an area button: the mark alone, the name stays for screen readers (link label) */}
        <span className={`topbar__name ${named && onAreaMenu ? 'visually-hidden' : ''}`}>{t('brand.name')}</span>
      </Link>
      {named && onAreaMenu ? (
        <button type="button" className="topbar__area topbar__area--button" aria-label={t('area.change', { title: areaName })} onClick={onAreaMenu} data-testid="topbar-area">
          <span className="topbar__area-name">{areaName}</span>
          <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : (
        (!compact || named) && (
          <span className="topbar__area" data-testid="topbar-area">
            {areaName}
          </span>
        )
      )}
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
