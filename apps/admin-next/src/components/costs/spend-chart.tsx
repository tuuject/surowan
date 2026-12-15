import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { CostSummary } from '@/lib/api/costs.ts';
import { roleLabel } from '@/lib/format';
import { bucketLabels, formatUsd, formatUsdTick, usdAxis } from './format';

interface SpendDatum {
  readonly start: string;
  readonly label: string;
  readonly cost: number;
  readonly entries: number;
  readonly roles: Readonly<Record<string, number>>;
}

const AXIS_TICK = { fontSize: 12, fill: 'var(--colors-text-muted)' };

/**
 * One series, one hue (the dataviz "sequential" default): a step of the
 * primary scale chosen per theme, so the bars keep their contrast on the dark
 * surface instead of inheriting the light step.
 */
const seriesColor = css({
  '--cost-series': 'token(colors.primary.600)',
  _dark: { '--cost-series': 'token(colors.primary.400)' },
});

const valueText = css({ textStyle: 'label', fontVariantNumeric: 'tabular-nums' });

function SpendTooltip({
  active,
  datum,
  heading,
}: {
  readonly active: boolean;
  readonly datum: SpendDatum | undefined;
  readonly heading: (start: string) => string;
}): ReactNode {
  const { t } = useTranslation();
  if (!active || datum === undefined) {
    return null;
  }
  const roles = Object.entries(datum.roles)
    .filter(([, cost]) => cost > 0)
    .sort((left, right) => right[1] - left[1]);
  return (
    <div
      className={css({
        textStyle: 'small',
        bg: 'surface',
        color: 'text',
        borderRadius: 'xl',
        borderWidth: '1px',
        borderColor: 'border',
        boxShadow: 'float',
        paddingInline: '3',
        paddingBlock: '2',
        minWidth: '180px',
        '& > :not(:last-child)': { marginBlockEnd: '2' },
      })}
    >
      <p className={css({ textStyle: 'label' })}>{heading(datum.start)}</p>
      <div className={css({ display: 'flex', justifyContent: 'space-between', gap: '4' })}>
        <span className={css({ color: 'text-muted' })}>{t('pages.costs.charges', { count: datum.entries })}</span>
        <span className={valueText}>{formatUsd(datum.cost)}</span>
      </div>
      {roles.length === 0 ? null : (
        <ul
          className={css({
            borderTopWidth: '1px',
            borderColor: 'divider',
            paddingBlockStart: '2',
            '& > :not(:last-child)': { marginBlockEnd: '1' },
          })}
        >
          {roles.map(([role, cost]) => (
            <li key={role} className={css({ display: 'flex', justifyContent: 'space-between', gap: '4' })}>
              <span className={css({ color: 'text-muted' })}>{roleLabel(role)}</span>
              <span className={css({ fontVariantNumeric: 'tabular-nums' })}>{formatUsd(cost)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Spend per bucket as columns from one baseline. Columns cap at 24px and keep
 * a 4px rounded top; the tooltip names the bucket, its spend, its number of
 * charges and the purposes it went to.
 */
export function SpendChart({ summary, height = 260 }: { readonly summary: CostSummary; readonly height?: number }) {
  const { t } = useTranslation();
  const labels = bucketLabels(summary);
  const data: SpendDatum[] = summary.series.map((bucket) => ({
    start: bucket.start,
    label: labels.tick(bucket.start),
    cost: bucket.cost,
    entries: bucket.entries,
    roles: bucket.roles,
  }));
  const axis = usdAxis(Math.max(0, ...data.map((datum) => datum.cost)));
  const tickWidth = Math.max(...axis.ticks.map((tick) => formatUsdTick(tick, axis.digits).length)) * 7 + 12;
  return (
    // A time axis stays LTR in Arabic too: the whole plot is isolated rather than half-mirrored.
    <div
      dir="ltr"
      className={seriesColor}
      style={{ height, width: '100%' }}
      role="img"
      aria-label={t('pages.costs.chartLabel', {
        total: formatUsd(summary.total_cost),
        from: labels.full(summary.from),
        to: labels.full(summary.series.at(-1)?.start ?? summary.from),
      })}
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="20%">
          <CartesianGrid vertical={false} stroke="var(--colors-divider)" />
          <XAxis
            dataKey="label"
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={{ stroke: 'var(--colors-divider)' }}
            interval="preserveStartEnd"
            minTickGap={12}
          />
          <YAxis
            ticks={[...axis.ticks]}
            domain={[0, axis.top]}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={tickWidth}
            tickFormatter={(value: number) => formatUsdTick(value, axis.digits)}
          />
          <Tooltip
            cursor={{ fill: 'var(--colors-surface-muted)' }}
            isAnimationActive={false}
            content={({ active, payload }) => (
              <SpendTooltip
                active={active}
                datum={payload[0]?.payload as SpendDatum | undefined}
                heading={labels.full}
              />
            )}
          />
          <Bar
            dataKey="cost"
            fill="var(--cost-series)"
            radius={[4, 4, 0, 0]}
            maxBarSize={24}
            minPointSize={0}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
