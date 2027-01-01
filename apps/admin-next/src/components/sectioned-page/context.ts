import { createContext, useContext } from 'react';
import { HEADER_HEIGHT, HEADER_OFFSET, SAFE_BOTTOM, STICKY_BAR_Z_INDEX } from '@/components/app-shell/shared';
import type { PageOutline } from './outline';

export const PageOutlineContext = createContext<PageOutline | null>(null);
export const PageSectionContext = createContext<string | null>(null);

export function usePageOutline() {
  const outline = useContext(PageOutlineContext);
  if (!outline) {
    throw new Error('PageSection and the targets inside it must be rendered inside a SectionedPage.');
  }
  return outline;
}

export function usePageSectionId() {
  const id = useContext(PageSectionContext);
  if (id === null) {
    throw new Error('A target must be rendered inside a PageSection.');
  }
  return id;
}

// Layout metrics shared by the parts. The two-column layout starts at a 720px container ('@container
// (min-width: 720px)', written out where used so Panda can read it).
// The shell publishes its sticky header's total height (topbar, plus the horizontal nav row when that
// layout is on) as a variable, so these offsets follow the chrome instead of assuming one topbar height.
/** Wide layout: where the sticky section list sits, and where a section's top lands when jumped to. */
export const WIDE_TOP = `calc(var(${HEADER_OFFSET}, ${HEADER_HEIGHT}) + 24px)`;
/** Stacked layout: below the header and the sticky section dropdown (a 36px trigger with 8px above and below). */
export const STACKED_TOP = `calc(var(${HEADER_OFFSET}, ${HEADER_HEIGHT}) + 52px + 16px)`;
/** Room a target keeps below itself when scrolled to, so the action bar (68px, 16px off the edge) doesn't cover it. */
export const BAR_CLEARANCE = `calc(100px + ${SAFE_BOTTOM})`;
/**
 * The measured clearance the ActionBar writes on the document root: its own height plus its sticky bottom inset plus
 * a small air gap. A one-line bar matches the fixed `BAR_CLEARANCE` above; a bar that wraps (a phone, a long error,
 * a conflict's Reload button) measures taller and the sections follow it. This is an intentional deviation from the
 * design-system upstream, whose skeleton keeps the fixed value.
 */
export const ACTION_BAR_CLEARANCE_VAR = '--app-action-bar-clearance';
/** The sticky dropdown and action bar paint over the content, under the topbar. */
export const STICKY_Z_INDEX = STICKY_BAR_Z_INDEX;
