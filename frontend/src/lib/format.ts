/**
 * Number formatting per DESIGN.md §2.2: decimal comma, narrow no-break space between
 * thousands, no-break space before units. The engine never rounds — only these helpers do.
 */
const NNBSP = ' ';
export const NBSP = ' ';

const cache = new Map<string, Intl.NumberFormat>();

function formatter(digits: number): Intl.NumberFormat {
  const key = String(digits);
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    cache.set(key, f);
  }
  return f;
}

export function fmtNum(value: number, digits = 0): string {
  const safe = Number.isFinite(value) ? value : 0;
  // Avoid "−0" after rounding.
  const rounded = Math.abs(safe) < 0.5 * 10 ** -digits ? 0 : safe;
  return formatter(digits).format(rounded).replace(/[   ]/g, NNBSP).replace('-', '−');
}

/** Value with unit, glued by a no-break space: "128 м³". */
export function withUnit(value: string, unit: string): string {
  return `${value}${NBSP}${unit}`;
}

/** l/s → m³/s with enough precision to stay non-zero for small flows. */
export function fmtM3s(lps: number): string {
  const m3s = lps / 1000;
  return fmtNum(m3s, m3s !== 0 && Math.abs(m3s) < 0.01 ? 3 : 2);
}

export function fmtPct(fraction: number): string {
  return fmtNum(fraction * 100, 0);
}
