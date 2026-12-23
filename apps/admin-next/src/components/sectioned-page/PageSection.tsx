import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, type ReactNode, useCallback } from 'react';
import { focusRing } from '@/components/app-shell/shared';
import { Panel } from '@/components/layout/panel';
import { PageSectionContext, usePageOutline } from './context';

export interface PageSectionProps {
  /** Stable key the navigation uses for this section. Unique within the page. */
  id: string;
  /** The heading, also the section's entry in the navigation. */
  title: string;
  description?: ReactNode;
  /** The section's action slot, at the inline end of the heading. */
  action?: ReactNode;
  /** `card` (the default) draws the Panel as a Koi Card; `plain` puts it straight on the page, for a section whose body is a list or a workspace. */
  variant?: 'card' | 'plain';
  children: ReactNode;
}

/**
 * One titled part of a SectionedPage. It registers itself with the page outline and draws the same
 * Panel the rest of the settings pages use, so a migrated page keeps its current card look: the
 * section is the Panel (a `role="region"`), never a `<section>` wrapped around one.
 */
export function PageSection({
  id,
  title,
  description,
  action,
  variant = 'card',
  children,
}: PageSectionProps): ReactElement {
  const outline = usePageOutline();
  const register = useCallback((el: HTMLDivElement) => outline.registerSection(id, title, el), [outline, id, title]);

  return (
    <PageSectionContext.Provider value={id}>
      <div
        ref={register}
        data-page-section={id}
        className={css({
          minWidth: '0',
          // The Panel's heading is the jump target after a navigation click; give it the keyboard focus ring.
          '& h2': { outline: 'none', borderRadius: 'sm', _focusVisible: focusRing },
        })}
      >
        <Panel title={title} description={description} action={action} headingTabIndex={-1} variant={variant}>
          {children}
        </Panel>
      </div>
    </PageSectionContext.Provider>
  );
}
