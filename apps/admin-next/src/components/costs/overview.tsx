import { useQuery } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Card } from '@tuuject/koi-react/card';
import { Empty } from '@tuuject/koi-react/empty';
import { Skeleton } from '@tuuject/koi-react/skeleton';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Tabs } from '@tuuject/koi-react/tabs';
import type { ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { COST_RANGES, type CostRange, type CostSummary } from '@/lib/api/costs.ts';
import { errorMessage } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import { costSummaryQuery } from '@/lib/queries';
import { ModelBreakdown, RoleBreakdown } from './breakdown';
import { bucketLabels, browserTimeZone, distinctModels, formatPercent, formatUsd, summarySpan } from './format';
import { SpendChart } from './spend-chart';

const CHART_HEIGHT = 260;

const statValue = css({
  textStyle: 'heading-1',
  fontWeight: 'bold',
  color: 'text',
  fontVariantNumeric: 'tabular-nums',
});

/** One figure of the range, the same shape as the overview page's: label, value, one muted hint. */
function StatTile({
  label,
  value,
  hint,
  loading,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
  readonly loading: boolean;
}): ReactElement {
  return (
    <Card>
      <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>{label}</p>
      <div className={css({ marginBlockStart: '1' })}>
        {loading ? (
          <Skeleton>
            <span className={statValue}>$00.00</span>
          </Skeleton>
        ) : (
          <span className={statValue}>{value}</span>
        )}
      </div>
      <p className={css({ margin: '0', marginBlockStart: '1', textStyle: 'small', color: 'text-muted' })}>
        {loading ? ' ' : hint}
      </p>
    </Card>
  );
}

function StatTiles({ summary, loading }: { readonly summary: CostSummary | undefined; readonly loading: boolean }) {
  const { t } = useTranslation();
  const peak = summary?.series.reduce<CostSummary['series'][number] | undefined>(
    (best, bucket) => (bucket.cost > 0 && (best === undefined || bucket.cost > best.cost) ? bucket : best),
    undefined,
  );
  const hourly = summary?.bucket === 'hour';
  const tokenTotal =
    summary === undefined
      ? 0
      : summary.tokens.input_tokens +
        summary.tokens.output_tokens +
        summary.tokens.cache_read_tokens +
        summary.tokens.cache_write_tokens;
  return (
    <div className={css({ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '4' })}>
      <StatTile
        label={t('pages.costs.statTotal')}
        value={summary === undefined ? '—' : formatUsd(summary.total_cost)}
        hint={summary === undefined ? '—' : summarySpan(summary)}
        loading={loading}
      />
      <StatTile
        label={t('pages.costs.statTokens')}
        value={summary === undefined ? '—' : formatNumber(tokenTotal)}
        hint={summary === undefined ? '—' : t('pages.costs.statTokensHint')}
        loading={loading}
      />
      <StatTile
        label={t('pages.costs.statAgentCacheHit')}
        value={summary === undefined ? '—' : formatPercent(summary.agent_cache_hit_rate)}
        hint={summary === undefined ? '—' : t('pages.costs.statAgentCacheHitHint')}
        loading={loading}
      />
      <StatTile
        label={t('pages.costs.statCharges')}
        value={summary === undefined ? '—' : formatNumber(summary.entry_count)}
        hint={summary === undefined ? '—' : t('pages.costs.modelCount', { count: distinctModels(summary.by_model) })}
        loading={loading}
      />
      <StatTile
        label={hourly ? t('pages.costs.statPeakHour') : t('pages.costs.statPeakDay')}
        value={peak === undefined ? '—' : formatUsd(peak.cost)}
        hint={
          peak === undefined || summary === undefined
            ? t('pages.costs.noSpend')
            : bucketLabels(summary).full(peak.start)
        }
        loading={loading}
      />
    </div>
  );
}

/** A card body that waits for the summary, then shows its content or the shared empty line. */
function SummaryBody({
  summary,
  loading,
  height,
  holdHeight = false,
  children,
}: {
  readonly summary: CostSummary | undefined;
  readonly loading: boolean;
  readonly height: number;
  /** Keeps the empty state as tall as the content it stands in for, so switching ranges does not jump. */
  readonly holdHeight?: boolean;
  readonly children: (summary: CostSummary) => ReactNode;
}): ReactNode {
  const { t } = useTranslation();
  if (loading) {
    return <Skeleton className={css({ width: '100%' })} style={{ height }} />;
  }
  if (summary === undefined) {
    return <p className={css({ margin: '0', color: 'text-muted' })}>—</p>;
  }
  if (summary.entry_count === 0) {
    return (
      <div
        className={css({ display: 'grid', placeItems: 'center' })}
        style={holdHeight ? { minHeight: height } : undefined}
      >
        <Empty variant="plain" title={t('pages.costs.noSpend')} />
      </div>
    );
  }
  return children(summary);
}

/**
 * The chart half of the page: one range switch drives the figures, the spend
 * columns and both breakdowns, all from one summary request in the reader's
 * own time zone.
 */
export function CostOverview({
  range,
  onRangeChange,
}: {
  readonly range: CostRange;
  readonly onRangeChange: (range: CostRange) => void;
}): ReactElement {
  const { t } = useTranslation();
  const query = useQuery(costSummaryQuery(range, browserTimeZone()));
  const summary = query.data;
  const loading = query.isPending;
  return (
    <section
      aria-labelledby="costs-overview-title"
      className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}
    >
      <div
        className={css({
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '3',
        })}
      >
        <h2 id="costs-overview-title" className={css({ margin: '0', textStyle: 'heading-2' })}>
          {t('pages.costs.overviewTitle')}
        </h2>
        <Tabs
          label={t('pages.costs.rangeLabel')}
          value={range}
          onChange={(next) => {
            const picked = COST_RANGES.find((candidate) => candidate === next);
            if (picked !== undefined) {
              onRangeChange(picked);
            }
          }}
          items={COST_RANGES.map((value) => ({ value, label: t(`pages.costs.ranges.${value}`) }))}
        />
      </div>
      {query.isError ? (
        <Alert tone="error" title={t('pages.costs.summaryFailed')}>
          {errorMessage(query.error)}
        </Alert>
      ) : null}
      <StatTiles summary={summary} loading={loading} />
      <Card title={range === '24h' ? t('pages.costs.hourlyTitle') : t('pages.costs.dailyTitle')}>
        <SummaryBody summary={summary} loading={loading} height={CHART_HEIGHT} holdHeight>
          {(loaded) => <SpendChart summary={loaded} height={CHART_HEIGHT} />}
        </SummaryBody>
      </Card>
      <div className={css({ display: 'grid', gap: '4', md: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } })}>
        <Card title={t('pages.costs.byRoleTitle')}>
          <SummaryBody summary={summary} loading={loading} height={160}>
            {(loaded) => <RoleBreakdown totals={loaded.by_role} />}
          </SummaryBody>
        </Card>
        <Card title={t('pages.costs.byModelTitle')}>
          <SummaryBody summary={summary} loading={loading} height={160}>
            {(loaded) => <ModelBreakdown totals={loaded.by_model} />}
          </SummaryBody>
        </Card>
      </div>
    </section>
  );
}
