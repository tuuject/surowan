import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactNode, useCallback } from 'react';
import { SAFE_BOTTOM } from '@/components/app-shell/shared';
import { ACTION_BAR_CLEARANCE_VAR, STICKY_Z_INDEX } from './context';

/** Air kept between the measured bar and the content it floats over. */
const CLEARANCE_MARGIN = 16;

/**
 * The floating bar at the bottom of a SectionedPage: a sticky glass strip that floats over the content while it
 * scrolls, and at the end of the page settles into its own space below the last section, so nothing stays hidden
 * under it. A page puts its status on the start and its buttons on the end.
 *
 * The bar measures itself (a callback ref plus a ResizeObserver, no effect) and writes its height plus its sticky
 * bottom inset, plus a small air gap, onto the document root as `--app-action-bar-clearance`. The page's sections use
 * that as their `scroll-margin-bottom`, so a bar that wraps onto a second line — a phone, a long error, a conflict's
 * Reload button — still leaves the control it covers clear of the sticky chrome. A one-line bar measures the same
 * value the fixed fallback assumes; a page without a bar keeps the fallback. The notifications, which live outside
 * the page, stack above the bar by the same value.
 */
export function ActionBar({ children }: { children: ReactNode }) {
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (el === null) {
      return;
    }
    const root = document.documentElement;
    const update = () => {
      // `bottom` is the sticky inset (16px plus the safe area); `getComputedStyle` resolves it to pixels.
      const inset = Number.parseFloat(getComputedStyle(el).bottom) || 0;
      const height = el.getBoundingClientRect().height;
      root.style.setProperty(ACTION_BAR_CLEARANCE_VAR, `${Math.ceil(height + inset + CLEARANCE_MARGIN)}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty(ACTION_BAR_CLEARANCE_VAR);
    };
  }, []);

  return (
    <div
      ref={measure}
      className={css({
        position: 'sticky',
        bottom: `calc(token(spacing.4) + ${SAFE_BOTTOM})`,
        zIndex: STICKY_Z_INDEX,
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '2',
        marginBlockStart: '6',
        // 16px around md buttons (radius 8) under a 24px corner: concentric.
        padding: '4',
        borderRadius: 'panel',
        // Floating chrome, like a Toast: no border, the shadow lifts it.
        bg: 'surface-glass-tint',
        backdropFilter: 'blur(var(--blurs-float))',
        boxShadow: 'float', // koi-allow-shadow: a sticky bar that floats over the page, like a Toast
      })}
    >
      {children}
    </div>
  );
}
