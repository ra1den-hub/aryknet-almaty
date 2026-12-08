import { useCallback, useEffect, useState } from 'react';
import { fetchWeather, WEATHER_ENABLED, WEATHER_REFRESH_MS, type WeatherState } from './openMeteo';
import type { WeatherMode } from './WeatherBanner';

const MODE_KEY = 'aryknet.weatherMode';

/**
 * Real weather, asked once and then every WEATHER_REFRESH_MS while the tab is visible. A failed refresh hides
 * the banner (null): stale weather is worse than none.
 */
export function useWeather(enabled = WEATHER_ENABLED): WeatherState | null {
  const [weather, setWeather] = useState<WeatherState | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let controller: AbortController | null = null;
    let lastAt = 0;
    const load = async () => {
      if (document.visibilityState === 'hidden') return;
      controller?.abort();
      controller = new AbortController();
      lastAt = Date.now();
      const next = await fetchWeather({ signal: controller.signal });
      if (!cancelled) setWeather(next);
    };
    void load();
    const id = window.setInterval(() => void load(), WEATHER_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAt >= WEATHER_REFRESH_MS) void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      controller?.abort();
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);
  return weather;
}

/** Real time or the simulator: remembered for the tab (sessionStorage), real time on a first visit. */
export function useWeatherMode(): [WeatherMode, (mode: WeatherMode) => void] {
  const [mode, setModeState] = useState<WeatherMode>(() => {
    try {
      return window.sessionStorage.getItem(MODE_KEY) === 'sim' ? 'sim' : 'live';
    } catch {
      return 'live';
    }
  });
  const setMode = useCallback((next: WeatherMode) => {
    setModeState(next);
    try {
      window.sessionStorage.setItem(MODE_KEY, next);
    } catch {
      // storage can be unavailable (private mode): the choice lasts until reload
    }
  }, []);
  return [mode, setMode];
}
