import { useNavigate, useSearch } from '@tanstack/react-router';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ListPageHeader } from '@/components/business';
import { CostEntries } from '@/components/costs/entries';
import { CostOverview } from '@/components/costs/overview';
import { COST_RANGES, type CostRange } from '@/lib/api/costs.ts';

const DEFAULT_RANGE: CostRange = '7d';

/**
 * Spending: the recent ranges as figures and a chart, then every ledger row.
 * The range lives in the URL next to the list's own filters (`?range=30d`),
 * and the list's form never touches it.
 */
export default function CostsPage(): ReactElement {
  const { t } = useTranslation();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const range = COST_RANGES.find((candidate) => candidate === search.range) ?? DEFAULT_RANGE;
  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '8' } })}>
      <ListPageHeader title={t('layout.nav.costs')} />
      <CostOverview
        range={range}
        onRangeChange={(next) => {
          void navigate({
            search: ((previous: Record<string, unknown>) => {
              const { range: _dropped, ...rest } = previous;
              return next === DEFAULT_RANGE ? rest : { ...rest, range: next };
            }) as never,
            replace: true,
          });
        }}
      />
      <CostEntries />
    </div>
  );
}
