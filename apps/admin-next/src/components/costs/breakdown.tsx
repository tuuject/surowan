import { css, cx } from '@tuuject/koi-react/styled-system/css';
import { Fragment, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TechText } from '@/components/business';
import type { CostModelTotal, CostRoleTotal } from '@/lib/api/costs.ts';
import { formatNumber, roleLabel } from '@/lib/format';
import { distinctModels, formatPercent, formatUsd } from './format';
import { foldModelTotals } from './fold';

/** Model rows past this fold into one "other models" row, so a long tail never outgrows the chart beside it. */
const MODEL_ROWS = 6;

/**
 * Width at which the four-column table fits without horizontal scrolling. It is
 * measured against the breakdown card itself: two desktop cards side by side
 * are still wide, while a phone card switches to the stacked cards.
 */
const wideOnly = css({ display: 'none', '@container (min-width: 480px)': { display: 'block' } });
const narrowOnly = css({ '@container (min-width: 480px)': { display: 'none' } });

interface RankedRow {
  readonly key: string;
  readonly name: ReactNode;
  readonly detail?: ReactNode;
  readonly cost: number;
  readonly entries: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly hitRate: number | null;
}

/** The chart's step of the primary scale, per theme, so the bars match the columns beside them. */
const bar = css({ height: '100%', borderRadius: 'full', bg: 'primary.600', _dark: { bg: 'primary.400' } });

const line = css({ display: 'block', textStyle: 'small', color: 'text-muted', fontVariantNumeric: 'tabular-nums' });
const cell = css({ paddingBlock: '2', verticalAlign: 'baseline' });
const numberCell = cx(
  cell,
  css({ paddingInlineStart: '3', textAlign: 'end', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }),
);
const headCell = css({
  paddingBlockEnd: '2',
  paddingInlineStart: '3',
  borderBottomWidth: '1px',
  borderColor: 'divider',
  whiteSpace: 'nowrap',
});
const stickyColumn = css({
  position: 'sticky',
  insetInlineStart: '0',
  bg: 'surface',
  paddingInlineEnd: '3',
});

function barWidth(cost: number, largest: number): string {
  return cost > 0 && largest > 0 ? `${Math.max(1, (cost / largest) * 100)}%` : '0%';
}

function RowName({ row }: { readonly row: RankedRow }): ReactElement {
  const { t } = useTranslation();
  return (
    <div className={css({ minWidth: '0', display: 'flex', flexWrap: 'wrap', columnGap: '2', rowGap: '1' })}>
      <span className={css({ overflowWrap: 'anywhere' })}>{row.name}</span>
      {row.detail === undefined ? null : (
        <span className={css({ color: 'text-muted', overflowWrap: 'anywhere' })}>{row.detail}</span>
      )}
      <span className={css({ color: 'text-muted', fontVariantNumeric: 'tabular-nums' })}>
        {t('pages.costs.charges', { count: row.entries })}
      </span>
    </div>
  );
}

/**
 * Ranked horizontal bars (dataviz "part-to-whole, compare the parts"): one
 * hue, largest first, every bar measured against the largest so they share a
 * baseline. Wide containers keep the semantic four-column table; narrow ones
 * switch to stacked cards with visible labels, never altering the table's
 * display roles (the inactive layout is `display: none`, so screen readers see
 * exactly one of them).
 */
function RankedBars({
  rows,
  hitRateLabel,
  nameLabel,
  tableLabel,
}: {
  readonly rows: readonly RankedRow[];
  readonly hitRateLabel: string;
  readonly nameLabel: string;
  readonly tableLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const largest = Math.max(0, ...rows.map((row) => row.cost));
  return (
    <div data-cost-breakdown="" className={css({ containerType: 'inline-size', minWidth: '0' })}>
      <section
        aria-label={tableLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the wide table's horizontal scroll region must be reachable by keyboard.
        tabIndex={0}
        className={cx(
          wideOnly,
          css({
            maxWidth: '100%',
            overflowX: 'auto',
            borderRadius: 'sm',
          }),
        )}
      >
        <table
          className={css({
            width: '100%',
            borderCollapse: 'collapse',
            textStyle: 'body',
          })}
        >
          <caption className={css({ srOnly: true })}>{tableLabel}</caption>
          <thead>
            <tr className={css({ textStyle: 'small', color: 'text-muted' })}>
              <th scope="col" className={cx(headCell, stickyColumn, css({ zIndex: 2, textAlign: 'start' }))}>
                {nameLabel}
              </th>
              <th scope="col" className={cx(headCell, css({ textAlign: 'end' }))}>
                {t('pages.costs.columns.tokens')}
              </th>
              <th scope="col" className={cx(headCell, css({ textAlign: 'end' }))}>
                {hitRateLabel}
              </th>
              <th scope="col" className={cx(headCell, css({ textAlign: 'end' }))}>
                {t('pages.costs.columns.cost')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <Fragment key={row.key}>
                <tr>
                  <th
                    scope="row"
                    className={cx(
                      cell,
                      stickyColumn,
                      css({
                        zIndex: 1,
                        textAlign: 'start',
                        fontWeight: 'normal',
                        minWidth: '120px',
                      }),
                    )}
                  >
                    <RowName row={row} />
                  </th>
                  <td
                    className={cx(
                      cell,
                      css({ paddingInlineStart: '3', textAlign: 'end', fontVariantNumeric: 'tabular-nums' }),
                    )}
                  >
                    <span className={css({ whiteSpace: 'nowrap' })}>
                      {formatNumber(row.inputTokens)} / {formatNumber(row.outputTokens)}
                    </span>
                    <span className={line}>
                      {t('pages.costs.cacheRead')} {formatNumber(row.cacheReadTokens)}
                    </span>
                    <span className={line}>
                      {t('pages.costs.cacheWrite')} {formatNumber(row.cacheWriteTokens)}
                    </span>
                  </td>
                  <td className={numberCell}>{formatPercent(row.hitRate)}</td>
                  <td className={cx(numberCell, css({ textStyle: 'label' }))}>{formatUsd(row.cost)}</td>
                </tr>
                {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: the bar row is purely decorative and has no focusable content. */}
                <tr aria-hidden="true">
                  <td colSpan={4} className={css({ paddingInlineEnd: '4', paddingBlockEnd: '3' })}>
                    <div className={css({ height: '8px' })}>
                      <div className={bar} style={{ width: barWidth(row.cost, largest) }} />
                    </div>
                  </td>
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </section>
      <section aria-label={tableLabel} className={narrowOnly}>
        <ul
          className={css({
            listStyle: 'none',
            margin: '0',
            padding: '0',
            '& > :not(:last-child)': { marginBlockEnd: '3' },
          })}
        >
          {rows.map((row) => (
            <li
              key={row.key}
              data-cost-breakdown-card=""
              className={css({
                minWidth: '0',
                padding: '3',
                borderWidth: '1px',
                borderColor: 'divider',
                borderRadius: 'xl',
              })}
            >
              <div
                className={css({
                  minWidth: '0',
                  display: 'flex',
                  alignItems: 'baseline',
                  justifyContent: 'space-between',
                  columnGap: '3',
                })}
              >
                <RowName row={row} />
                <span
                  data-cost-amount=""
                  className={css({
                    textStyle: 'heading-3',
                    flexShrink: '0',
                    whiteSpace: 'nowrap',
                    fontVariantNumeric: 'tabular-nums',
                  })}
                >
                  {formatUsd(row.cost)}
                </span>
              </div>
              <dl
                className={css({
                  margin: '0',
                  marginBlockStart: '3',
                  '& > :not(:last-child)': { marginBlockEnd: '1' },
                })}
              >
                <div
                  className={css({
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    columnGap: '3',
                  })}
                >
                  <dt className={css({ textStyle: 'small', color: 'text-muted' })}>
                    {t('pages.costs.columns.tokens')}
                  </dt>
                  <dd className={css({ margin: '0', textAlign: 'end', fontVariantNumeric: 'tabular-nums' })}>
                    {formatNumber(row.inputTokens)} / {formatNumber(row.outputTokens)}
                  </dd>
                </div>
                <div
                  className={css({
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    columnGap: '3',
                  })}
                >
                  <dt className={css({ textStyle: 'small', color: 'text-muted' })}>{t('pages.costs.cacheRead')}</dt>
                  <dd className={css({ margin: '0', textAlign: 'end', fontVariantNumeric: 'tabular-nums' })}>
                    {formatNumber(row.cacheReadTokens)}
                  </dd>
                </div>
                <div
                  className={css({
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    columnGap: '3',
                  })}
                >
                  <dt className={css({ textStyle: 'small', color: 'text-muted' })}>{t('pages.costs.cacheWrite')}</dt>
                  <dd className={css({ margin: '0', textAlign: 'end', fontVariantNumeric: 'tabular-nums' })}>
                    {formatNumber(row.cacheWriteTokens)}
                  </dd>
                </div>
                <div
                  className={css({
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    columnGap: '3',
                  })}
                >
                  <dt className={css({ textStyle: 'small', color: 'text-muted' })}>{hitRateLabel}</dt>
                  <dd className={css({ margin: '0', textAlign: 'end', fontVariantNumeric: 'tabular-nums' })}>
                    {formatPercent(row.hitRate)}
                  </dd>
                </div>
              </dl>
              <div aria-hidden="true" className={css({ height: '8px', marginBlockStart: '3' })}>
                <div className={bar} style={{ width: barWidth(row.cost, largest) }} />
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function RoleBreakdown({ totals }: { readonly totals: readonly CostRoleTotal[] }): ReactElement {
  const { t } = useTranslation();
  return (
    <RankedBars
      tableLabel={t('pages.costs.byRoleTitle')}
      nameLabel={t('pages.costs.columns.role')}
      hitRateLabel={t('pages.costs.cacheHitRate')}
      rows={totals.map((total) => ({
        key: total.role,
        name: roleLabel(total.role),
        cost: total.cost,
        entries: total.entries,
        inputTokens: total.input_tokens,
        outputTokens: total.output_tokens,
        cacheReadTokens: total.cache_read_tokens,
        cacheWriteTokens: total.cache_write_tokens,
        hitRate: total.cache_hit_rate,
      }))}
    />
  );
}

export function ModelBreakdown({ totals }: { readonly totals: readonly CostModelTotal[] }): ReactElement {
  const { t } = useTranslation();
  const shown = totals.slice(0, MODEL_ROWS);
  const rest = totals.slice(MODEL_ROWS);
  const rows: RankedRow[] = shown.map((total) => ({
    key: `${total.provider ?? ''}\u0000${total.model}`,
    name: <TechText>{total.model}</TechText>,
    ...(total.provider === null ? {} : { detail: <TechText>{total.provider}</TechText> }),
    cost: total.cost,
    entries: total.entries,
    inputTokens: total.input_tokens,
    outputTokens: total.output_tokens,
    cacheReadTokens: total.cache_read_tokens,
    cacheWriteTokens: total.cache_write_tokens,
    hitRate: total.agent_cache_hit_rate,
  }));
  if (rest.length > 0) {
    const folded = foldModelTotals(rest);
    rows.push({
      key: '\u0000other',
      name: t('pages.costs.otherModels', { count: distinctModels(rest) }),
      ...folded,
    });
  }
  return (
    <RankedBars
      tableLabel={t('pages.costs.byModelTitle')}
      nameLabel={t('pages.costs.columns.model')}
      hitRateLabel={t('pages.costs.agentCacheHitRate')}
      rows={rows}
    />
  );
}
