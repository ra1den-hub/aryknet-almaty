/**
 * Mobile bottom sheet (DESIGN.md §3.4): peek / half / full, dragged by the handle with
 * `transform: translateY`, released to the nearest snap (fast flicks go with the gesture).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n/i18n';

export type SheetSnap = 'peek' | 'half' | 'full';

/** Height of the folded sheet; also reserved by the map page shell before the sheet exists. */
export const PEEK_PX = 132;
const HALF_VH = 0.52;
const FULL_GAP_PX = 64;
const FLICK_PX_PER_MS = 0.5;
const TAP_PX = 6;
const ORDER: SheetSnap[] = ['peek', 'half', 'full'];

export function snapHeight(snap: SheetSnap, viewport: number): number {
  if (snap === 'peek') return PEEK_PX;
  if (snap === 'half') return Math.round(viewport * HALF_VH);
  return viewport - FULL_GAP_PX;
}

interface BottomSheetProps {
  snap: SheetSnap;
  onSnap: (snap: SheetSnap) => void;
  peek: ReactNode;
  children: ReactNode;
}

function useViewportHeight(): number {
  const [h, setH] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = () => setH(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return h;
}

export function BottomSheet({ snap, onSnap, peek, children }: BottomSheetProps) {
  const { t } = useI18n();
  const vh = useViewportHeight();
  const fullH = snapHeight('full', vh);
  const sheetRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startY: number; startOffset: number; lastY: number; lastT: number; v: number; moved: boolean } | null>(null);

  const offsetFor = useCallback((s: SheetSnap) => fullH - snapHeight(s, vh), [fullH, vh]);

  // Layout effect: the first position is set before the first paint, so the sheet does not slide
  // down from fully open when the page mounts (it is on screen while the map is still loading).
  useLayoutEffect(() => {
    const el = sheetRef.current;
    if (!el || drag.current) return;
    el.style.transform = `translateY(${offsetFor(snap)}px)`;
  }, [snap, offsetFor]);

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startY: e.clientY, startOffset: offsetFor(snap), lastY: e.clientY, lastT: e.timeStamp, v: 0, moved: false };
    sheetRef.current?.classList.add('is-dragging');
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    const el = sheetRef.current;
    if (!d || !el) return;
    const dy = e.clientY - d.startY;
    if (Math.abs(dy) > TAP_PX) d.moved = true;
    const dt = Math.max(1, e.timeStamp - d.lastT);
    d.v = (e.clientY - d.lastY) / dt;
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    const offset = Math.min(offsetFor('peek'), Math.max(0, d.startOffset + dy));
    el.style.transform = `translateY(${offset}px)`;
  };

  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    drag.current = null;
    sheetRef.current?.classList.remove('is-dragging');
    if (!d) return;
    if (!d.moved) {
      // tap on the handle cycles peek → half → full → peek
      onSnap(ORDER[(ORDER.indexOf(snap) + 1) % ORDER.length] as SheetSnap);
      return;
    }
    const offset = Math.min(offsetFor('peek'), Math.max(0, d.startOffset + (e.clientY - d.startY)));
    let next: SheetSnap;
    if (Math.abs(d.v) > FLICK_PX_PER_MS) {
      const i = ORDER.indexOf(snap);
      next = (d.v < 0 ? ORDER[Math.min(i + 1, 2)] : ORDER[Math.max(i - 1, 0)]) as SheetSnap;
    } else {
      next = ORDER.reduce((best, s) => (Math.abs(offsetFor(s) - offset) < Math.abs(offsetFor(best) - offset) ? s : best), snap);
    }
    if (next === snap && sheetRef.current) sheetRef.current.style.transform = `translateY(${offsetFor(snap)}px)`;
    onSnap(next);
  };

  return (
    <div
      ref={sheetRef}
      className={`sheet is-${snap}`}
      style={{ height: fullH, ['--sheet-offset' as string]: `${offsetFor(snap)}px` }}
      data-testid="sheet"
      data-snap={snap}
    >
      <button
        type="button"
        className="sheet__handle"
        aria-label={t('sheet.handle')}
        aria-expanded={snap !== 'peek'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          onSnap(ORDER[(ORDER.indexOf(snap) + 1) % ORDER.length] as SheetSnap);
        }}
        data-testid="sheet-handle"
      >
        <span className="sheet__grip" aria-hidden="true" />
      </button>
      <div className="sheet__peek">{peek}</div>
      <div className="sheet__body" hidden={snap === 'peek'}>
        {children}
      </div>
    </div>
  );
}
