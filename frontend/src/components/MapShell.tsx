import type { CSSProperties } from 'react';
import { useIsMobile, useIsTablet } from '../hooks/useMediaQuery';
import { PEEK_PX } from './BottomSheet';
import { MapLoader } from './MapLoader';
import { TopBar } from './TopBar';

/** `--sheet-peek`: room the folded bottom sheet takes on phones (the loader centres above it). */
export const sheetPeekStyle = { ['--sheet-peek' as string]: `${PEEK_PX}px` } as CSSProperties;

/**
 * The map page before its code and data arrive: the real top bar, the panel (or the folded sheet)
 * as a skeleton, and the map loader. Lives in the entry chunk, so it is on screen with the first
 * render of `/map`; the page then replaces it in place, without a jump.
 */
export function MapShell() {
  const mobile = useIsMobile();
  const tablet = useIsTablet();
  return (
    <div className={`map-page ${mobile ? 'is-mobile' : ''} ${tablet ? 'is-tablet' : ''}`} style={mobile ? sheetPeekStyle : undefined} data-testid="map-shell">
      <TopBar offline={false} mock={false} compact={mobile || tablet} />
      <main className="map-main">
        {mobile ? (
          <div className="sheet sheet--shell" aria-hidden="true">
            <span className="sheet__grip" />
            <div className="skeleton skeleton--cta" />
            <div className="skeleton skeleton--line" />
          </div>
        ) : (
          <div className="panel panel--shell" aria-hidden="true">
            <div className="shell-group">
              <div className="skeleton skeleton--label" />
              <div className="skeleton skeleton--control" />
              <div className="skeleton skeleton--control" />
              <div className="skeleton skeleton--control" />
            </div>
            <div className="skeleton skeleton--cta" />
            <div className="shell-group">
              <div className="skeleton" />
              <div className="skeleton" />
              <div className="skeleton" />
            </div>
          </div>
        )}
        <MapLoader done={false} />
      </main>
    </div>
  );
}
