import { css } from '@tuuject/koi-react/styled-system/css';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { type ColumnSpec, JsonViewer, KvList, StateBadge, TextValue } from '@/components/business';
import { AuditRecords } from '@/components/invocations/audit-records';
import { TabContent } from '@/components/invocations/shared';
import type { InvocationDetail, ModelCallEntry } from '@/lib/api/invocations.ts';
import { formatCost, formatDuration, formatNumber, roleLabel } from '@/lib/format';

function ToolsInRequest({ tools }: { readonly tools: readonly string[] | null }): React.ReactNode {
  if (tools === null) {
    return <TextValue value={null} />;
  }
  return (
    <div className={css({ display: 'flex', flexWrap: 'wrap', gap: '1', whiteSpace: 'normal' })}>
      {tools.map((name) => (
        <code
          key={name}
          className={css({
            textStyle: 'small',
            borderRadius: 'lg',
            bg: 'surface-muted',
            paddingInline: '1',
            paddingBlock: '1',
            fontFamily: 'mono',
          })}
        >
          {name}
        </code>
      ))}
    </div>
  );
}

export function ModelCallsTab({ invocation }: { readonly invocation: InvocationDetail }): React.ReactNode {
  const { t } = useTranslation();
  const MODEL_CALL_COLUMNS: readonly ColumnSpec<ModelCallEntry>[] = [
    {
      key: 'role',
      title: t('invocations.invocationDetail.modelColumns.role'),
      // A role label is a sentence, not an id: "Bilderkennung im Chat" is wider
      // than this column at the table's minimum width and must wrap, not ellipsize.
      render: (row) => <TextValue value={roleLabel(row.role)} className={css({ whiteSpace: 'normal' })} />,
    },
    {
      key: 'model',
      title: t('invocations.invocationDetail.modelColumns.model'),
      render: (row) => (
        <div className={css({ minWidth: '0', whiteSpace: 'normal', '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <span className={css({ overflowWrap: 'anywhere' })}>{row.model}</span>
          <span
            className={css({ display: 'block', textStyle: 'small', color: 'text-muted', overflowWrap: 'anywhere' })}
          >
            {/* The header only says "Model" now; name the provider for a reader navigating by column. */}
            <span className={css({ srOnly: true })}>{t('invocations.invocationDetail.modelColumns.provider')}</span>
            {row.provider}
          </span>
        </div>
      ),
    },
    {
      key: 'attempt',
      title: t('invocations.invocationDetail.modelColumns.attempt'),
      align: 'right',
      width: 100,
      render: (row) => String(row.attempt),
    },
    {
      key: 'state',
      title: t('invocations.invocationDetail.modelColumns.state'),
      width: 132,
      render: (row) => <StateBadge state={row.state} />,
    },
    {
      key: 'input',
      title: t('invocations.invocationDetail.modelColumns.input'),
      align: 'right',
      width: 116,
      render: (row) => formatNumber(row.input_tokens),
    },
    {
      key: 'output',
      title: t('invocations.invocationDetail.modelColumns.output'),
      align: 'right',
      width: 116,
      render: (row) => formatNumber(row.output_tokens),
    },
    {
      key: 'cost',
      title: t('invocations.invocationDetail.modelColumns.cost'),
      align: 'right',
      width: 100,
      render: (row) => formatCost(row.cost),
    },
    {
      key: 'duration',
      title: t('invocations.invocationDetail.modelColumns.duration'),
      align: 'right',
      width: 100,
      render: (row) => formatDuration(row.duration_ms),
    },
  ];
  return (
    <TabContent count={invocation.model_calls.length} message={t('invocations.invocationDetail.emptyModelCalls')}>
      <AuditRecords
        summaryKeys={['model', 'attempt']}
        columns={MODEL_CALL_COLUMNS}
        data={invocation.model_calls}
        rowKey={(row) => row.id}
        // Eight columns, two of them free text, need more room than the other audit tabs.
        minTableWidth={1040}
        expandedRender={(row) => (
          <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '3' } })}>
            <KvList
              className={css({ md: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } })}
              items={[
                {
                  label: t('invocations.invocationDetail.modelColumns.cacheRead'),
                  value: formatNumber(row.cache_read_tokens),
                },
                {
                  label: t('invocations.invocationDetail.modelColumns.cacheWrite'),
                  value: formatNumber(row.cache_write_tokens),
                },
                {
                  label: t('invocations.invocationDetail.modelColumns.total'),
                  value: formatNumber(row.total_tokens),
                },
                {
                  label: t('invocations.invocationDetail.modelColumns.toolsInRequest'),
                  value: <ToolsInRequest tools={row.tools} />,
                },
                {
                  label: t('invocations.invocationDetail.modelColumns.error'),
                  value: <TextValue value={row.error_code} />,
                },
              ]}
            />
            {row.request_json !== null ? (
              <JsonViewer
                value={row.request_json}
                title={t('invocations.invocationDetail.modelCall.requestPayload')}
                downloadFileName={`model-call-${row.id}-request.json`}
              />
            ) : null}
            {row.response_json !== null ? (
              <JsonViewer
                value={row.response_json}
                title={t('invocations.invocationDetail.modelCall.responseStatus')}
              />
            ) : null}
            {row.error_detail !== null ? (
              <div>
                <p className={css({ textStyle: 'small', color: 'text-muted', marginBlockEnd: '1' })}>
                  {t('invocations.invocationDetail.modelCall.fullErrorDetails')}
                </p>
                <pre
                  className={css({
                    textStyle: 'small',
                    maxHeight: '240px',
                    overflow: 'auto',
                    borderRadius: 'lg',
                    borderWidth: '1px',
                    borderColor: 'border',
                    bg: 'surface-muted',
                    padding: '2',
                    overflowWrap: 'anywhere',
                    whiteSpace: 'pre-wrap',
                  })}
                >
                  {row.error_detail}
                </pre>
              </div>
            ) : null}
          </div>
        )}
      />
    </TabContent>
  );
}
