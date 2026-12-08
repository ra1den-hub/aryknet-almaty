import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchSignals, liveAt, SIGNALS_POLL_MS, type LiveSignal, type SignalsSnapshot } from './api';

/** Labels ("N мин назад") and expiry are re-read this often between polls. */
const TICK_MS = 30_000;

export interface SignalsState {
  /** Live marks at `now`; empty without a backend or before the first answer. */
  signals: LiveSignal[];
  receivedAt: number;
  now: number;
  /** Ask again now (after the user shared a mark of their own). */
  refresh: () => void;
}

/**
 * Polls GET /signals every SIGNALS_POLL_MS while the page is visible (a hidden tab does not poll and asks
 * once when it comes back). A failed poll keeps the last list (marks still expire on time); a 429 waits
 * its Retry-After. `apiUrl` null: nothing is fetched.
 */
export function useSignals(apiUrl: string | null, enabled = true): SignalsState {
  const [snapshot, setSnapshot] = useState<SignalsSnapshot | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const pollRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!apiUrl || !enabled) return undefined;
    let cancelled = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    let lastAt = 0;
    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, ms);
    };
    async function poll() {
      if (cancelled) return;
      if (document.visibilityState === 'hidden') return; // resumed by visibilitychange
      controller?.abort();
      controller = new AbortController();
      lastAt = Date.now();
      const outcome = await fetchSignals(apiUrl as string, { signal: controller.signal });
      if (cancelled) return;
      if (outcome.ok) {
        setSnapshot(outcome.snapshot);
        setNow(Date.now());
      }
      schedule(outcome.ok || outcome.retryAfterS === undefined ? SIGNALS_POLL_MS : Math.max(SIGNALS_POLL_MS, outcome.retryAfterS * 1000));
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastAt >= SIGNALS_POLL_MS) void poll();
    };
    pollRef.current = () => void poll();
    void poll();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      controller?.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      pollRef.current = () => undefined;
    };
  }, [apiUrl, enabled]);

  useEffect(() => {
    if (!snapshot) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, [snapshot]);

  const refresh = useCallback(() => pollRef.current(), []);
  const signals = useMemo(() => (snapshot ? liveAt(snapshot, now) : []), [snapshot, now]);
  return { signals, receivedAt: snapshot?.receivedAt ?? now, now, refresh };
}
