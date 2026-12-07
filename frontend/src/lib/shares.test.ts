import { describe, expect, it } from 'vitest';
import { wholePercents } from './shares';

describe('wholePercents', () => {
  it('adds up to exactly 100', () => {
    expect(wholePercents([11.1, 80.8, 8.1, 0])).toEqual([11, 81, 8, 0]);
    const p = wholePercents([10.9, 71.4, 7.7, 9.9]);
    expect(p.reduce((s, v) => s + v, 0)).toBe(100);
    expect(wholePercents([1, 1, 1])).toEqual([34, 33, 33]);
  });

  it('keeps zeros for no runoff and ignores negative float noise', () => {
    expect(wholePercents([0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
    expect(wholePercents([50, 50, -1e-12])).toEqual([50, 50, 0]);
  });
});
