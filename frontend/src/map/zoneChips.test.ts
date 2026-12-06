import { describe, expect, it } from 'vitest';
import { declutterChips, zoneDiameter } from './zoneChips';

describe('zoneDiameter', () => {
  it('keeps the full size at zoom 16 and closer, shrinks when zoomed out, never below the floor', () => {
    expect(zoneDiameter(1715, 16)).toBe(128);
    expect(zoneDiameter(1715, 17)).toBe(128);
    expect(zoneDiameter(1715, 15)).toBeCloseTo(64);
    expect(zoneDiameter(1715, 12)).toBeCloseTo(128 * 0.35);
    expect(zoneDiameter(0, 10)).toBeGreaterThanOrEqual(16);
  });
  it('grows with the volume', () => {
    expect(zoneDiameter(404, 16)).toBeLessThan(zoneDiameter(1715, 16));
  });
});

describe('declutterChips', () => {
  const zone = (id: string, x: number, volume: number) => ({ id, x, y: 300, d: 40, volume, text: `${volume} м³` });

  it('shows every chip when the zones are far apart', () => {
    const r = declutterChips([zone('a', 100, 10), zone('b', 400, 20)]);
    expect([...r.values()].every((c) => c.shown && c.extra === 0)).toBe(true);
  });

  it('folds overlapping chips into the biggest zone as +N', () => {
    const r = declutterChips([zone('small', 140, 112), zone('big', 100, 1715), zone('mid', 180, 404)]);
    expect(r.get('big')).toEqual({ shown: true, extra: 2 });
    expect(r.get('small')?.shown).toBe(false);
    expect(r.get('mid')?.shown).toBe(false);
  });

  it('is independent of input order', () => {
    const a = declutterChips([zone('x', 100, 50), zone('y', 120, 50)]);
    const b = declutterChips([zone('y', 120, 50), zone('x', 100, 50)]);
    expect([...a.entries()].sort()).toEqual([...b.entries()].sort());
  });
});
