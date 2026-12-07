import { lazy, Suspense, useEffect } from 'react';
import { usePathname } from './lib/router';
import HeroPage from './pages/HeroPage';
import { MapShell } from './components/MapShell';
import { preloadMap, preloadMapWhenIdle } from './map/preload';

// MapLibre is the heaviest dependency; the hero must not wait for it (LCP).
const MapPage = lazy(() => import('./pages/MapPage'));

export function App() {
  const path = usePathname();
  const isMap = path.replace(/\/+$/, '') === '/map';

  useEffect(() => {
    // On /map: page, map, data and worker in parallel. On the hero: warm them in idle time.
    if (isMap) {
      preloadMap();
      return undefined;
    }
    return preloadMapWhenIdle();
  }, [isMap]);

  return (
    <div className="app">
      {isMap ? (
        <Suspense fallback={<MapShell />}>
          <MapPage />
        </Suspense>
      ) : (
        <HeroPage />
      )}
    </div>
  );
}
