import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactNode, useCallback, useState, useSyncExternalStore } from 'react';
import { BAR_CLEARANCE, PageOutlineContext, STACKED_TOP, WIDE_TOP, ACTION_BAR_CLEARANCE_VAR } from './context';
import { PageOutline } from './outline';
import { SectionMenu, SectionNav } from './SectionNav';

export interface SectionedPageProps {
  /** An outline to read and navigate from outside; one is created here when omitted. */
  outline?: PageOutline;
  /** Marks at the inline end of each navigation entry: unsaved, invalid, anything the page wants to flag. */
  renderNavEnd?: (sectionId: string) => ReactNode;
  /** The floating bar's content, rendered below the page's own content. */
  actionBar?: ReactNode;
  /** PageSections. */
  children: ReactNode;
}

/**
 * A page in named sections: a sticky section list beside it (a dropdown above it in narrow containers), a
 * scrollspy, and a floating action bar. The skeleton is layout only: sections register themselves through
 * PageSection, and the page owns what the bar says and does.
 *
 * Use it for a page whose values are not one react-hook-form form (page state, several independent forms, inline
 * edits). A form page keeps its own save flow and fills `actionBar`.
 */
export function SectionedPage({ outline, renderNavEnd, actionBar, children }: SectionedPageProps) {
  const [own] = useState(() => new PageOutline());
  const pageOutline = outline ?? own;
  const attach = useCallback((el: HTMLDivElement) => pageOutline.attach(el), [pageOutline]);
  const startEdge = useCallback((el: HTMLDivElement) => pageOutline.registerEdge('start', el), [pageOutline]);
  const endEdge = useCallback((el: HTMLDivElement) => pageOutline.registerEdge('end', el), [pageOutline]);
  const { sections } = useSyncExternalStore(pageOutline.subscribe, pageOutline.getStructure);

  return (
    <PageOutlineContext.Provider value={pageOutline}>
      <div
        ref={attach}
        data-sectioned-page
        className={css({
          // Lays out by its own width, not the viewport's: a collapsed sidebar changes the room it has.
          containerType: 'inline-size',
          // Jump targets land below the sticky chrome and clear of the action bar. The scrollspy reads the
          // sections' value back, so its line moves with the layout. Every descendant gets the clearance too:
          // the browser scrolls a focused control into view, and it must clear the sticky dropdown and the bar.
          // The bar's own measured clearance wins when it has one; the fixed value is the fallback for a page
          // without a bar (and before the bar's first measurement).
          '& [data-page-section], & [data-page-section] *, & [data-page-target], & [data-page-target] *': {
            scrollMarginTop: STACKED_TOP,
            scrollMarginBottom: `var(${ACTION_BAR_CLEARANCE_VAR}, ${BAR_CLEARANCE})`,
          },
        })}
      >
        <div
          className={css({
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr)',
            '@container (min-width: 720px)': {
              gridTemplateColumns: '200px minmax(0, 1fr)',
              columnGap: '8',
              '& [data-page-section], & [data-page-section] *, & [data-page-target], & [data-page-target] *': {
                scrollMarginTop: WIDE_TOP,
              },
            },
          })}
        >
          <SectionNav outline={pageOutline} sections={sections} renderEnd={renderNavEnd} />
          {/* The dropdown and the bar stick within this column, so it has to be as tall as the page. */}
          <div className={css({ minWidth: '0' })}>
            <SectionMenu outline={pageOutline} sections={sections} renderEnd={renderNavEnd} />
            <div ref={startEdge} />
            {/* The section rhythm, so a page that passes its sections straight in still gets the same gap a form
                page's sections do. */}
            <div className={css({ display: 'flex', flexDirection: 'column', gap: '6' })}>{children}</div>
            <div ref={endEdge} />
            {actionBar}
          </div>
        </div>
      </div>
    </PageOutlineContext.Provider>
  );
}
