/**
 * Area switcher (DESIGN.md §10.1): navigation, not a radio group — two links, the current one with
 * `aria-current="page"`. A plain click changes the address in place (the map page remounts for the
 * new area); Ctrl/⌘-click opens the area in a new tab. After the switch the focus stays on the link
 * of the new area, which is now the current one.
 */
import { useEffect, useRef } from 'react';
import { AREA_IDS, areaHref, fallbackTitle, registryTitle } from '../data/areas';
import { translate, useI18n, type Lang, type MessageKey } from '../i18n/i18n';
import ru from '../i18n/ru.json';
import { isPlainClick, navigate } from '../lib/router';

/** What should take focus once the page of the new area has mounted. */
type FocusRequest = 'area' | 'jury' | null;
let focusRequest: FocusRequest = null;

/** Called before a switch: the switcher link (or the jury CTA in the pilot) takes focus after it. */
export function requestFocusAfterSwitch(target: Exclude<FocusRequest, null>): void {
  focusRequest = target;
}

/** The request is kept until the final page (not the loading shell) has taken it. */
export function takeFocusRequest(target: Exclude<FocusRequest, null>, final: boolean): boolean {
  if (focusRequest !== target) return false;
  if (final) focusRequest = null;
  return true;
}

const hasKey = (key: string): key is MessageKey => key in ru;

/**
 * Short name of an area (DESIGN.md §10.1): `title_short_*` ?? `title_*` from the registry ?? the
 * i18n pack (`area.<id>`) ?? the Russian title. `topbar` names the area in the top bar, where an
 * i18n `area.<id>.topbar` wins ("Центр Алматы" for the pilot, as before areas existed).
 */
export function areaTitle(area: string, lang: Lang, place: 'switch' | 'topbar' = 'switch'): string {
  const topbarKey = `area.${area}.topbar`;
  if (place === 'topbar' && hasKey(topbarKey)) return translate(lang, topbarKey);
  const fromRegistry = registryTitle(area, lang);
  if (fromRegistry) return fromRegistry;
  const key = `area.${area}`;
  return hasKey(key) ? translate(lang, key) : fallbackTitle(area);
}

/** Several areas are built: the switcher and area names are shown at all. */
export const MULTI_AREA = AREA_IDS.length >= 2;

interface AreaSwitcherProps {
  current: string;
  /** Final page (not the loading shell): a pending focus request is consumed here. */
  final?: boolean;
  /** Bumped by the phone's top bar button: focus the current link (DESIGN.md §10.1). */
  focusSignal?: number;
}

export function AreaSwitcher({ current, final = false, focusSignal = 0 }: AreaSwitcherProps) {
  const { t, lang } = useI18n();
  const currentRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (takeFocusRequest('area', final)) currentRef.current?.focus();
  }, [current, final]);

  useEffect(() => {
    if (focusSignal > 0) currentRef.current?.focus();
  }, [focusSignal]);

  if (!MULTI_AREA) return null;
  return (
    <nav className="area-switch" aria-label={t('area.nav')} data-testid="area-switch">
      {AREA_IDS.map((id) => {
        const isCurrent = id === current;
        return (
          <a
            key={id}
            ref={isCurrent ? currentRef : undefined}
            href={areaHref(id)}
            className={`area-switch__link ${isCurrent ? 'is-current' : ''}`}
            aria-current={isCurrent ? 'page' : undefined}
            data-testid={`area-link-${id}`}
            onClick={(e) => {
              if (!isPlainClick(e)) return;
              e.preventDefault();
              if (isCurrent) return;
              requestFocusAfterSwitch('area');
              navigate(areaHref(id), { scroll: false });
            }}
          >
            {areaTitle(id, lang)}
          </a>
        );
      })}
    </nav>
  );
}
