import { useEffect, useRef, useState } from 'react';

const easeOut = (x: number) => 1 - (1 - x) ** 3;

/** Animated number for the totals tiles (DESIGN.md §5.4, `--t-count`). */
export function useCountUp(target: number, durationMs: number): number {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  const shown = useRef(target);

  useEffect(() => {
    if (durationMs <= 0 || from.current === target) {
      from.current = target;
      shown.current = target;
      setValue(target);
      return;
    }
    const start = performance.now();
    const origin = shown.current;
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / durationMs);
      const v = origin + (target - origin) * easeOut(p);
      shown.current = v;
      setValue(v);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);

  return value;
}
