import { useEffect, useState } from 'react';

const TICK_MS = 1000;

/** Whole seconds left until `until` (ms since epoch), rounded up; 0 when it has passed or is unset. */
export function secondsLeft(until: number | null, now: number): number {
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / TICK_MS));
}

/** Seconds left until `until`, re-rendering once a second while it runs. */
export function useCountdown(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (until === null || until <= Date.now()) return undefined;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= until) window.clearInterval(id);
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [until]);
  return secondsLeft(until, now);
}
