import { useCallback, useState } from 'react';

/**
 * Tracks a container's inline size so a layout can switch on the room it
 * actually has. The window is the wrong measure for that: with the navigation
 * on the left the content area is hundreds of pixels narrower than the viewport
 * suggests, so a viewport breakpoint shows a dense table exactly where it no
 * longer fits.
 *
 * Returns the ref callback and the measured width; the width is `null` until
 * the first measure, so the caller can render an empty container instead of
 * committing a composition it is about to replace.
 */
export function useContainerWidth(): [(node: HTMLElement | null) => (() => void) | undefined, number | null] {
  const [width, setWidth] = useState<number | null>(null);
  const measure = useCallback((node: HTMLElement | null): (() => void) | undefined => {
    if (node === null) {
      return undefined;
    }
    const update = () => setWidth(node.getBoundingClientRect().width);
    // Measure on attach: the observer's first callback lands a frame later, and
    // the wrong composition for one frame reads as a flash.
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [measure, width];
}
