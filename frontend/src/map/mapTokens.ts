/**
 * MapLibre paint properties cannot reference CSS custom properties, so the map reads the
 * design tokens from tokens.css once at start-up. Fallbacks equal tokens.css (DESIGN.md §2.4)
 * and are used only where computed styles are unavailable (tests, SSR).
 */
const FALLBACK = {
  '--bg-0': '#06101F',
  '--bg-1': '#0B1A30',
  '--bg-2': '#12263F',
  '--line-control': '#4F78A8',
  '--text-1': '#E8F1FA',
  '--text-2': '#A3B8CF',
  '--text-3': '#7F97B3',
  '--ink': '#04121F',
  '--water': '#22D3FF',
  '--water-dim': '#2B9BD9',
  '--water-idle': '#2A5B85',
  '--water-core': '#BDF3FF',
  '--warn': '#FFD23F',
  '--road': '#FF8A1F',
  '--flood': '#FF4558',
  '--map-street-minor': '#1B3554',
  '--map-street-major': '#24476C',
  '--map-outside': '#040B16',
  '--map-frame': '#2C4D75',
} as const;

export type MapTokenName = keyof typeof FALLBACK;
export type MapTokens = Record<MapTokenName, string>;

export function readMapTokens(): MapTokens {
  const result = { ...FALLBACK } as MapTokens;
  if (typeof window === 'undefined') return result;
  const style = window.getComputedStyle(document.documentElement);
  for (const name of Object.keys(FALLBACK) as MapTokenName[]) {
    const value = style.getPropertyValue(name).trim();
    if (value) result[name] = value;
  }
  return result;
}

/** Load → colour stops shared by the map, particles, legend and segment card (DESIGN.md §4.1). */
export const LOAD_STOPS = [0, 0.01, 0.6, 0.85, 1] as const;

export function loadStopColors(t: MapTokens): string[] {
  return [t['--water-idle'], t['--water-dim'], t['--water'], t['--warn'], t['--flood']];
}

/** Piecewise colour for canvas drawing (particles): same stops, no interpolation needed there. */
export function particleColor(load: number, t: MapTokens): string {
  if (load >= 1) return t['--flood'];
  if (load >= 0.85) return t['--warn'];
  return t['--water'];
}
