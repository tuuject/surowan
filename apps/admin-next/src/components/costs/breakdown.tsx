import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { TechText } from '@/components/business';
import type { CostModelTotal, CostRoleTotal } from '@/lib/api/costs.ts';
import { roleLabel } from '@/lib/format';
import { distinctModels, formatUsd } from './format';

/** Model rows past this fold into one "other models" row, so a long tail never outgrows the chart beside it. */
const MODEL_ROWS = 6;

interface RankedRow {
  readonly key: string;
  readonly name: ReactNode;
  readonly detail?: ReactNode;
  readonly cost: number;
  readonly entries: number;
}

/** The chart's step of the primary scale, per theme, so the bars match the columns beside them. */
const bar = css({ height: '100%', borderRadius: 'full', bg: 'primary.600', _dark: { bg: 'primary.400' } });

/**
 * Ranked horizontal bars (dataviz "part-to-whole, compare the parts"): one
 * hue, largest first, every bar measured against the largest so they share a
 * baseline. The figure at the end is the row's spend; its charge count rides the name line.
 */
function RankedBars({ rows }: { readonly rows: readonly RankedRow[] }): ReactElement {
  const { t } = useTranslation();
  const largest = Math.max(0, ...rows.map((row) => row.cost));
  return (
    <ul className={css({ '& > :not(:last-child)': { marginBlockEnd: '4' } })}>
      {rows.map((row) => (
        <li
          key={row.key}
          className={css({
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) auto',
            columnGap: '4',
            rowGap: '2',
            alignItems: 'baseline',
          })}
        >
          <div className={css({ minWidth: '0', display: 'flex', flexWrap: 'wrap', columnGap: '2', rowGap: '1' })}>
            <span className={css({ overflowWrap: 'anywhere' })}>{row.name}</span>
            {row.detail === undefined ? null : (
              <span className={css({ color: 'text-muted', overflowWrap: 'anywhere' })}>{row.detail}</span>
            )}
            <span className={css({ color: 'text-muted', fontVariantNumeric: 'tabular-nums' })}>
              {t('pages.costs.charges', { count: row.entries })}
            </span>
          </div>
          <span className={css({ textStyle: 'label', fontVariantNumeric: 'tabular-nums' })}>{formatUsd(row.cost)}</span>
          <div className={css({ gridColumn: '1 / -1', height: '8px' })} aria-hidden="true">
            <div
              className={bar}
              style={{ width: largest > 0 ? `${Math.max(1, (row.cost / largest) * 100)}%` : '0%' }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function RoleBreakdown({ totals }: { readonly totals: readonly CostRoleTotal[] }): ReactElement {
  return (
    <RankedBars
      rows={totals.map((total) => ({
        key: total.role,
        name: roleLabel(total.role),
        cost: total.cost,
        entries: total.entries,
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
  }));
  if (rest.length > 0) {
    rows.push({
      key: '\u0000other',
      name: t('pages.costs.otherModels', { count: distinctModels(rest) }),
      cost: rest.reduce((sum, total) => sum + total.cost, 0),
      entries: rest.reduce((sum, total) => sum + total.entries, 0),
    });
  }
  return <RankedBars rows={rows} />;
}
