import { css } from '@tuuject/koi-react/styled-system/css';
import { Tooltip } from '@tuuject/koi-react/tooltip';
import { type ReactElement, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChatFilter,
  ChatLabel,
  type ColumnSpec,
  ListSearchForm,
  QuerySelectField,
  QueryTextField,
  SnapshotList,
  TableShell,
  TechText,
  TextValue,
  TimeText,
  ToneBadge,
  useResolveChatHost,
} from '@/components/business';
import { AppLink } from '@/components/router-links';
import type { Page } from '@/lib/api/core.ts';
import { COST_BILLING, COST_ROLES, type CostBilling, type CostEntry, type CostPage } from '@/lib/api/costs.ts';
import { formatNumber, roleLabel } from '@/lib/format';
import { HOST_KINDS, hostName } from '@/lib/host';
import { chatQuery, optionalQuery, useListQuery } from '@/lib/list-query';
import { costsQuery } from '@/lib/queries';
import { formatUsd } from './format';

const EMPTY_FILTERS = { role: '', billing: '', host: '', chat: '', model: '' };

const BILLING_LABEL_KEYS: Record<CostBilling, 'pages.costs.billingPaid' | 'pages.costs.billingFree'> = {
  paid: 'pages.costs.billingPaid',
  free: 'pages.costs.billingFree',
};

/** A URL filter value outside its allowed set is treated as unset, never sent to the API. */
function allowedFilter<T extends string>(value: string, allowed: readonly T[]): T | undefined {
  return (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

const mutedLine = css({ display: 'block', textStyle: 'small', color: 'text-muted' });

/** The list endpoint adds `total_cost` to the shared page shape; the shared list only knows the shape. */
function isCostPage(page: Page<CostEntry>): page is CostPage {
  return typeof (page as Partial<CostPage>).total_cost === 'number';
}

/**
 * A record the ledger outlived: its name stays readable but is no link, and
 * the second line says why. The tooltip carries the longer explanation for
 * readers who hover or focus it.
 */
function GoneRecord({
  label,
  status,
  explanation,
}: {
  readonly label: string;
  readonly status: string;
  readonly explanation: string;
}): ReactElement {
  return (
    <Tooltip content={explanation}>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the tooltip's explanation must be reachable by keyboard too. */}
      <span tabIndex={0} aria-disabled="true" className={css({ color: 'text-muted', borderRadius: 'sm' })}>
        {label}
        <span className={mutedLine}>{status}</span>
      </span>
    </Tooltip>
  );
}

function RelatedRecord({ row }: { readonly row: CostEntry }): ReactElement {
  const { t } = useTranslation();
  if (row.invocation !== null) {
    const label = t('pages.costs.relatedInvocation', { id: row.invocation.id });
    return row.invocation.available ? (
      <AppLink to="/invocations/$invocationId" params={{ invocationId: row.invocation.id }}>
        {label}
      </AppLink>
    ) : (
      <GoneRecord label={label} status={t('pages.costs.purged')} explanation={t('pages.costs.invocationPurged')} />
    );
  }
  if (row.image_generation !== null) {
    const label = t('pages.costs.relatedImage');
    return row.image_generation.available ? (
      <AppLink to="/image-generations/$generationId" params={{ generationId: row.image_generation.id }}>
        {label}
      </AppLink>
    ) : (
      <GoneRecord label={label} status={t('pages.costs.deleted')} explanation={t('pages.costs.imageDeleted')} />
    );
  }
  return <span className={css({ color: 'text-muted' })}>—</span>;
}

/** The ledger's rows, newest first, with the same filter form and snapshot paging as the other audit lists. */
export function CostEntries(): ReactElement {
  const { t } = useTranslation();
  const query = useListQuery(EMPTY_FILTERS);
  const resolveChatHost = useResolveChatHost();
  const { host, chat, model } = query.value;
  const role = allowedFilter(query.value.role, COST_ROLES) ?? '';
  const billing = allowedFilter(query.value.billing, COST_BILLING) ?? '';
  const formValue = { ...query.value, role, billing };
  const filters = useMemo(
    () => ({
      role: optionalQuery(role),
      billing: optionalQuery(billing),
      host: optionalQuery(host),
      chat: chatQuery(chat, host),
      model: optionalQuery(model),
    }),
    [role, billing, host, chat, model],
  );
  const filtered = Object.values(filters).some((value) => value !== undefined);

  const columns: readonly ColumnSpec<CostEntry>[] = [
    {
      key: 'time',
      title: t('pages.costs.columns.time'),
      width: 184,
      skeleton: '2026-01-18 10:58:15',
      render: (row) => <TimeText value={row.occurred_at} />,
    },
    {
      key: 'role',
      title: t('pages.costs.columns.role'),
      // A purpose is a phrase ("Bilderkennung im Chat"): it wraps instead of ellipsizing.
      width: 128,
      render: (row) => <TextValue value={roleLabel(row.role)} className={css({ whiteSpace: 'normal' })} />,
    },
    {
      key: 'model',
      title: t('pages.costs.columns.model'),
      render: (row) => (
        <div className={css({ minWidth: '0', whiteSpace: 'normal' })}>
          <span className={css({ overflowWrap: 'anywhere' })}>
            <TechText>{row.model}</TechText>
          </span>
          {row.provider === null ? null : (
            <span
              className={css({ display: 'block', textStyle: 'small', color: 'text-muted', overflowWrap: 'anywhere' })}
            >
              <span className={css({ srOnly: true })}>{t('pages.costs.columns.provider')}</span>
              {row.provider}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'chat',
      title: t('pages.costs.columns.chat'),
      render: (row) =>
        row.chat === null ? (
          <span className={css({ color: 'text-muted' })}>—</span>
        ) : (
          <div className={css({ minWidth: '0', whiteSpace: 'normal', overflowWrap: 'anywhere' })}>
            <ChatLabel chat={row.chat} />
            {row.chat.message_thread_id === 0 ? null : (
              <span className={mutedLine}>
                {t('invocations.invocations.topicLabel', { id: row.chat.message_thread_id })}
              </span>
            )}
          </div>
        ),
    },
    {
      key: 'tokens',
      title: t('pages.costs.columns.tokens'),
      align: 'right',
      width: 164,
      render: (row) => {
        const hasTokens =
          row.input_tokens !== null ||
          row.output_tokens !== null ||
          row.cache_read_tokens !== null ||
          row.cache_write_tokens !== null;
        if (!hasTokens) {
          return <span className={css({ color: 'text-muted' })}>—</span>;
        }
        const hasMain = row.input_tokens !== null || row.output_tokens !== null;
        const hasCache = row.cache_read_tokens !== null || row.cache_write_tokens !== null;
        return (
          <span className={css({ fontVariantNumeric: 'tabular-nums' })}>
            {hasMain ? (
              <span className={css({ display: 'block' })}>
                {formatNumber(row.input_tokens)} / {formatNumber(row.output_tokens)}
              </span>
            ) : null}
            {hasCache ? (
              <>
                <span className={mutedLine}>
                  {t('pages.costs.cacheRead')} {formatNumber(row.cache_read_tokens)}
                </span>
                <span className={mutedLine}>
                  {t('pages.costs.cacheWrite')} {formatNumber(row.cache_write_tokens)}
                </span>
              </>
            ) : null}
          </span>
        );
      },
    },
    {
      key: 'cost',
      title: t('pages.costs.columns.cost'),
      align: 'right',
      width: 96,
      render: (row) =>
        row.cost === 0 ? (
          <ToneBadge tone="neutral">{t('pages.costs.free')}</ToneBadge>
        ) : (
          <span className={css({ fontVariantNumeric: 'tabular-nums' })}>{formatUsd(row.cost)}</span>
        ),
    },
    {
      key: 'related',
      title: t('pages.costs.columns.related'),
      width: 160,
      skeleton: t('pages.costs.relatedInvocation', { id: '4127' }),
      // An id may push the label past the column: it wraps onto a second line rather than being clipped.
      render: (row) => (
        <div className={css({ whiteSpace: 'normal' })}>
          <RelatedRecord row={row} />
        </div>
      ),
    },
  ];

  return (
    <section
      aria-labelledby="costs-entries-title"
      className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}
    >
      <h2 id="costs-entries-title" className={css({ margin: '0', textStyle: 'heading-2' })}>
        {t('pages.costs.entriesTitle')}
      </h2>
      <ListSearchForm value={formValue} emptyValue={EMPTY_FILTERS} onSearch={query.apply} resolve={resolveChatHost}>
        {({ draft, change }) => (
          <>
            <QuerySelectField
              label={t('pages.costs.rolePlaceholder')}
              value={draft.role}
              onChange={(next) => change({ role: next })}
              options={COST_ROLES.map((value) => ({ value, label: roleLabel(value) }))}
            />
            <QuerySelectField
              label={t('pages.costs.billingPlaceholder')}
              value={draft.billing}
              onChange={(next) => change({ billing: next })}
              options={COST_BILLING.map((value) => ({ value, label: t(BILLING_LABEL_KEYS[value]) }))}
            />
            <QuerySelectField
              label={t('invocations.invocations.hostPlaceholder')}
              value={draft.host}
              onChange={(next) => change({ host: next, chat: '' })}
              options={HOST_KINDS.map((value) => ({ value, label: hostName(value) }))}
            />
            <ChatFilter
              value={draft.chat}
              host={draft.host}
              onChange={(next) => change({ chat: next })}
              onHostChange={(next) => change({ host: next })}
            />
            <QueryTextField
              label={t('invocations.invocations.modelPlaceholder')}
              value={draft.model}
              onChange={(next) => change({ model: next })}
            />
          </>
        )}
      </ListSearchForm>
      <SnapshotList
        factory={costsQuery}
        filters={filters}
        footer={(page) =>
          isCostPage(page) ? (
            <span className={css({ textStyle: 'small', color: 'text-muted', fontVariantNumeric: 'tabular-nums' })}>
              {t('pages.costs.filteredTotal', { value: formatUsd(page.total_cost) })}
            </span>
          ) : null
        }
        renderItems={(items, { loading }) => (
          <TableShell
            columns={columns}
            data={items}
            rowKey={(row) => row.id}
            loading={loading}
            minWidth={1040}
            emptyText={filtered ? t('pages.costs.noMatches') : t('pages.costs.noEntries')}
          />
        )}
      />
    </section>
  );
}
