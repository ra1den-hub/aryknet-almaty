import { lazy, Suspense, useEffect } from 'react';
import { usePathname } from './lib/router';
import HeroPage from './pages/HeroPage';

// MapLibre is the heaviest dependency; the hero must not wait for it (LCP).
const MapPage = lazy(() => import('./pages/MapPage'));

export function App() {
  const path = usePathname();
  const isMap = path.replace(/\/+$/, '') === '/map';

  useEffect(() => {
    // Warm the map chunk while the visitor reads the hero.
    if (!isMap) {
      const id = window.setTimeout(() => void import('./pages/MapPage'), 1500);
      return () => window.clearTimeout(id);
    }
  }, [isMap]);

  return (
    <div className="app">
      {isMap ? (
        <Suspense fallback={<div className="map-page map-page--blank" aria-busy="true" />}>
          <MapPage />
        </Suspense>
      ) : (
        <HeroPage />
      )}
    </div>
  );
}
