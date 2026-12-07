import { useSyncExternalStore } from 'react';

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export const useReducedMotion = () => useMediaQuery('(prefers-reduced-motion: reduce)');
/** DESIGN.md §3: <768 mobile (bottom sheet). */
export const useIsMobile = () => useMediaQuery('(max-width: 767.98px)');
/** DESIGN.md §3.3: 768–1023 tablet (narrower panel and card). */
export const useIsTablet = () => useMediaQuery('(min-width: 768px) and (max-width: 1023.98px)');
