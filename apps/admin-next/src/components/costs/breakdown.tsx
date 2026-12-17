import { css, cx } from '@tuuject/koi-react/styled-system/css';
import { Fragment, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TechText } from '@/components/business';
import type { CostModelTotal, CostRoleTotal } from '@/lib/api/costs.ts';
import { formatNumber, roleLabel } from '@/lib/format';
import { cacheHitRate, distinctModels, formatPercent, formatUsd } from './format';

/** Model rows past this fold into one "other models" row, so a long tail never outgrows the chart beside it. */
const MODEL_ROWS = 6;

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
  textAlign: 'end',
  whiteSpace: 'nowrap',
});

/**
 * Ranked horizontal bars (dataviz "part-to-whole, compare the parts"): one
 * hue, largest first, every bar measured against the largest so they share a
 * baseline. Each row also carries its token sums and cache hit rate beside the
 * spend in one semantic table, so headers stay aligned with their columns and
 * the first column remains readable while the card scrolls sideways on narrow
 * screens.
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
    <section
      aria-label={tableLabel}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the horizontal scroll region must be reachable by keyboard too.
      tabIndex={0}
      className={css({
        maxWidth: '100%',
        overflowX: 'auto',
        borderRadius: 'sm',
      })}
    >
      <table
        className={css({
          width: '100%',
          minWidth: '520px',
          borderCollapse: 'collapse',
          textStyle: 'body',
        })}
      >
        <caption className={css({ srOnly: true })}>{tableLabel}</caption>
        <thead>
          <tr className={css({ textStyle: 'small', color: 'text-muted' })}>
            <th scope="col" className={cx(headCell, css({ textAlign: 'start' }))}>
              {nameLabel}
            </th>
            <th scope="col" className={headCell}>
              {t('pages.costs.columns.tokens')}
            </th>
            <th scope="col" className={headCell}>
              {hitRateLabel}
            </th>
            <th scope="col" className={headCell}>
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
                    css({
                      position: 'sticky',
                      insetInlineStart: '0',
                      zIndex: 1,
                      bg: 'surface',
                      paddingInlineEnd: '3',
                      textAlign: 'start',
                      fontWeight: 'normal',
                      minWidth: '120px',
                    }),
                  )}
                >
                  <div
                    className={css({
                      minWidth: '0',
                      display: 'flex',
                      flexWrap: 'wrap',
                      columnGap: '2',
                      rowGap: '1',
                    })}
                  >
                    <span className={css({ overflowWrap: 'anywhere' })}>{row.name}</span>
                    {row.detail === undefined ? null : (
                      <span className={css({ color: 'text-muted', overflowWrap: 'anywhere' })}>{row.detail}</span>
                    )}
                    <span className={css({ color: 'text-muted', fontVariantNumeric: 'tabular-nums' })}>
                      {t('pages.costs.charges', { count: row.entries })}
                    </span>
                  </div>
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
              <tr>
                <td colSpan={4} className={css({ paddingInlineEnd: '4', paddingBlockEnd: '3' })}>
                  <div aria-hidden="true" className={css({ height: '8px' })}>
                    <div
                      className={bar}
                      style={{
                        width: row.cost > 0 && largest > 0 ? `${Math.max(1, (row.cost / largest) * 100)}%` : '0%',
                      }}
                    />
                  </div>
                </td>
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
    </section>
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
    const agentInput = rest.reduce((sum, total) => sum + total.agent_input_tokens, 0);
    const agentCacheRead = rest.reduce((sum, total) => sum + total.agent_cache_read_tokens, 0);
    const agentCacheWrite = rest.reduce((sum, total) => sum + total.agent_cache_write_tokens, 0);
    rows.push({
      key: '\u0000other',
      name: t('pages.costs.otherModels', { count: distinctModels(rest) }),
      cost: rest.reduce((sum, total) => sum + total.cost, 0),
      entries: rest.reduce((sum, total) => sum + total.entries, 0),
      inputTokens: rest.reduce((sum, total) => sum + total.input_tokens, 0),
      outputTokens: rest.reduce((sum, total) => sum + total.output_tokens, 0),
      cacheReadTokens: rest.reduce((sum, total) => sum + total.cache_read_tokens, 0),
      cacheWriteTokens: rest.reduce((sum, total) => sum + total.cache_write_tokens, 0),
      hitRate: cacheHitRate(agentInput, agentCacheRead, agentCacheWrite),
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
