import { describe, expect, it, vi } from 'vitest';
import { revealNearest, scrollBehavior } from './reveal';

describe('revealNearest', () => {
  it('scrolls the least distance, smoothly by default', () => {
    const scrollIntoView = vi.fn();
    revealNearest({ scrollIntoView }, false);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  });

  it('jumps without animation under prefers-reduced-motion', () => {
    const scrollIntoView = vi.fn();
    revealNearest({ scrollIntoView }, true);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    expect(scrollBehavior(true)).toBe('auto');
  });

  it('does nothing without an element', () => {
    expect(() => revealNearest(null, false)).not.toThrow();
    expect(() => revealNearest(undefined, true)).not.toThrow();
  });
});
