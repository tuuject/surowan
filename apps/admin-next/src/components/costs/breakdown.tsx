import { css, cx } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TechText } from '@/components/business';
import type { CostModelTotal, CostRoleTotal } from '@/lib/api/costs.ts';
import { formatNumber, roleLabel } from '@/lib/format';
import { distinctModels, formatPercent, formatUsd } from './format';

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

const grid = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto auto auto',
  columnGap: '4',
  alignItems: 'baseline',
});

const numberCell = css({ fontVariantNumeric: 'tabular-nums', textAlign: 'end', whiteSpace: 'nowrap' });
const line = css({ display: 'block', textStyle: 'small', color: 'text-muted', fontVariantNumeric: 'tabular-nums' });

/**
 * Ranked horizontal bars (dataviz "part-to-whole, compare the parts"): one
 * hue, largest first, every bar measured against the largest so they share a
 * baseline. Each row also carries its token sums and cache hit rate beside the
 * spend; the column header names the rate the caller asks for.
 */
function RankedBars({
  rows,
  hitRateLabel,
}: {
  readonly rows: readonly RankedRow[];
  readonly hitRateLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const largest = Math.max(0, ...rows.map((row) => row.cost));
  return (
    <div>
      <div
        className={cx(
          grid,
          css({
            paddingBlockEnd: '2',
            borderBottomWidth: '1px',
            borderColor: 'divider',
            textStyle: 'small',
            color: 'text-muted',
          }),
        )}
      >
        <span />
        <span className={css({ textAlign: 'end' })}>{t('pages.costs.columns.tokens')}</span>
        <span className={css({ textAlign: 'end' })}>{hitRateLabel}</span>
        <span className={css({ textAlign: 'end' })}>{t('pages.costs.columns.cost')}</span>
      </div>
      <ul className={css({ marginBlockStart: '3', '& > :not(:last-child)': { marginBlockEnd: '4' } })}>
        {rows.map((row) => (
          <li key={row.key} className={cx(grid, css({ rowGap: '2' }))}>
            <div className={css({ minWidth: '0', display: 'flex', flexWrap: 'wrap', columnGap: '2', rowGap: '1' })}>
              <span className={css({ overflowWrap: 'anywhere' })}>{row.name}</span>
              {row.detail === undefined ? null : (
                <span className={css({ color: 'text-muted', overflowWrap: 'anywhere' })}>{row.detail}</span>
              )}
              <span className={css({ color: 'text-muted', fontVariantNumeric: 'tabular-nums' })}>
                {t('pages.costs.charges', { count: row.entries })}
              </span>
            </div>
            <div className={css({ textAlign: 'end', fontVariantNumeric: 'tabular-nums' })}>
              <span className={css({ whiteSpace: 'nowrap' })}>
                {formatNumber(row.inputTokens)} / {formatNumber(row.outputTokens)}
              </span>
              <span className={line}>
                {t('pages.costs.cacheRead')} {formatNumber(row.cacheReadTokens)}
              </span>
              <span className={line}>
                {t('pages.costs.cacheWrite')} {formatNumber(row.cacheWriteTokens)}
              </span>
            </div>
            <span className={numberCell}>{formatPercent(row.hitRate)}</span>
            <span className={cx(numberCell, css({ textStyle: 'label' }))}>{formatUsd(row.cost)}</span>
            <div className={css({ gridColumn: '1 / -1', height: '8px' })} aria-hidden="true">
              <div
                className={bar}
                style={{ width: largest > 0 ? `${Math.max(1, (row.cost / largest) * 100)}%` : '0%' }}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RoleBreakdown({ totals }: { readonly totals: readonly CostRoleTotal[] }): ReactElement {
  const { t } = useTranslation();
  return (
    <RankedBars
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
    rows.push({
      key: '\u0000other',
      name: t('pages.costs.otherModels', { count: distinctModels(rest) }),
      cost: rest.reduce((sum, total) => sum + total.cost, 0),
      entries: rest.reduce((sum, total) => sum + total.entries, 0),
      inputTokens: rest.reduce((sum, total) => sum + total.input_tokens, 0),
      outputTokens: rest.reduce((sum, total) => sum + total.output_tokens, 0),
      cacheReadTokens: rest.reduce((sum, total) => sum + total.cache_read_tokens, 0),
      cacheWriteTokens: rest.reduce((sum, total) => sum + total.cache_write_tokens, 0),
      hitRate: null,
    });
  }
  return <RankedBars hitRateLabel={t('pages.costs.agentCacheHitRate')} rows={rows} />;
}
