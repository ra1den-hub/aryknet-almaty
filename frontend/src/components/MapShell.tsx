import type { CSSProperties, ReactNode } from 'react';
import { areaFromSearch } from '../data/areas';
import { useIsMobile, useIsTablet } from '../hooks/useMediaQuery';
import { useI18n } from '../i18n/i18n';
import { useLocation } from '../lib/router';
import { PEEK_PX } from './BottomSheet';
import { MapLoader } from './MapLoader';
import { TopBar } from './TopBar';

/** `--sheet-peek`: room the folded bottom sheet takes on phones (the loader centres above it). */
export const sheetPeekStyle = { ['--sheet-peek' as string]: `${PEEK_PX}px` } as CSSProperties;

interface MapShellProps {
  /** Defaults to the area of the address. */
  area?: string;
  /** Loader line naming the area (after a switch). */
  loaderText?: string;
  /** Desktop: real controls at the top of the panel (switcher, rain), skeletons under them. */
  panel?: ReactNode;
  /** false: the area failed to load — no loader; `children` carries the error. */
  busy?: boolean;
  children?: ReactNode;
}

function PanelSkeleton() {
  return (
    <>
      <div className="skeleton skeleton--cta" />
      <div className="shell-group">
        <div className="skeleton" />
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
    </>
  );
}

/**
 * The map page before its code and data arrive: the real top bar, the panel (or the folded sheet)
 * as a skeleton, and the map loader. Lives in the entry chunk, so it is on screen with the first
 * render of `/map`; the page then replaces it in place, without a jump. While an area loads after
 * a switch, the panel keeps the switcher and the rain controls working (`panel`).
 */
export function MapShell({ area, loaderText, panel, busy = true, children }: MapShellProps) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  const tablet = useIsTablet();
  const { search } = useLocation();
  const shownArea = area ?? areaFromSearch(search);
  return (
    <div className={`map-page ${mobile ? 'is-mobile' : ''} ${tablet ? 'is-tablet' : ''}`} style={mobile ? sheetPeekStyle : undefined} data-testid="map-shell">
      <TopBar mock={false} compact={mobile || tablet} area={shownArea} />
      <main className="map-main" aria-busy={busy || undefined}>
        {mobile ? (
          <div className="sheet sheet--shell" aria-hidden="true">
            <span className="sheet__grip" />
            <div className="skeleton skeleton--cta" />
            <div className="skeleton skeleton--line" />
          </div>
        ) : panel ? (
          <aside className="panel panel--loading" aria-label={t('panel.aria')}>
            {panel}
            <div className="panel--loading__rest" aria-hidden="true">
              <PanelSkeleton />
            </div>
          </aside>
        ) : (
          <div className="panel panel--shell" aria-hidden="true">
            <div className="shell-group">
              <div className="skeleton skeleton--label" />
              <div className="skeleton skeleton--control" />
              <div className="skeleton skeleton--control" />
              <div className="skeleton skeleton--control" />
            </div>
            <PanelSkeleton />
          </div>
        )}
        {busy && <MapLoader done={false} text={loaderText} />}
        {children}
      </main>
    </div>
  );
}
