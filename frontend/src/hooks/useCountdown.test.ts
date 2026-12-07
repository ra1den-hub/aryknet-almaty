import { describe, expect, it } from 'vitest';
import { secondsLeft } from './useCountdown';

describe('secondsLeft', () => {
  it('rounds up and stops at zero', () => {
    expect(secondsLeft(null, 1000)).toBe(0);
    expect(secondsLeft(6000, 1000)).toBe(5);
    expect(secondsLeft(6000, 1001)).toBe(5);
    expect(secondsLeft(6000, 5999)).toBe(1);
    expect(secondsLeft(6000, 6000)).toBe(0);
    expect(secondsLeft(6000, 9000)).toBe(0);
  });
});
