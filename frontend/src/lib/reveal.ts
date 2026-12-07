/** Scrolling that respects `prefers-reduced-motion` (DESIGN.md: no smooth scroll when reduced). */

export const scrollBehavior = (reducedMotion: boolean): ScrollBehavior => (reducedMotion ? 'auto' : 'smooth');

/**
 * Brings `el` into view of its scroll container with the least movement: nothing happens when it
 * is already visible, otherwise its nearest edge is aligned (its `scroll-margin` included).
 */
export function revealNearest(el: Pick<Element, 'scrollIntoView'> | null | undefined, reducedMotion: boolean): void {
  el?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: scrollBehavior(reducedMotion) });
}
