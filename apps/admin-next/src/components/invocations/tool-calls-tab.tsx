import { css } from '@tuuject/koi-react/styled-system/css';
import type React from 'react';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { type ColumnSpec, JsonViewer, KvList, MonoValue, StateBadge, TextValue, TimeText } from '@/components/business';
import { AuditRecords } from '@/components/invocations/audit-records';
import { TabContent, YesNoBadge } from '@/components/invocations/shared';
import type { InvocationDetail, ToolCallEntry } from '@/lib/api/invocations.ts';
import { formatDuration, kindLabel } from '@/lib/format';
import { parseSendArguments } from '@/lib/timeline';
import { ToolResult } from './tool-result';

function SendArgumentsSummary({ argumentsJson }: { readonly argumentsJson: string }): ReactElement {
  const { t } = useTranslation();
  const parsed = parseSendArguments(argumentsJson);
  return (
    <div className={css({ marginBlockEnd: '2' })}>
      <p className={css({ textStyle: 'small', color: 'text-muted', marginBlockEnd: '1' })}>
        {t('invocations.invocationDetail.sendArguments.title')}
      </p>
      <KvList
        className={css({
          md: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
          '@media (min-width: 1024px)': { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' },
        })}
        items={[
          {
            label: t('invocations.invocationDetail.sendArguments.kind'),
            value: <TextValue value={parsed.kind === null ? null : kindLabel(parsed.kind)} />,
          },
          { label: t('invocations.invocationDetail.sendArguments.text'), value: <TextValue value={parsed.text} /> },
          {
            label: t('invocations.invocationDetail.sendArguments.stickerRef'),
            value: <TextValue value={parsed.sticker_ref} />,
          },
          {
            label: t('invocations.invocationDetail.sendArguments.replyToMessage'),
            value: <TextValue value={parsed.reply_to_message_id} />,
          },
        ]}
      />
    </div>
  );
}

export function ToolCallsTab({ invocation }: { readonly invocation: InvocationDetail }): React.ReactNode {
  const { t } = useTranslation();
  const TOOL_CALL_COLUMNS: readonly ColumnSpec<ToolCallEntry>[] = [
    {
      key: 'tool',
      title: t('invocations.invocationDetail.toolColumns.tool'),
      render: (row) => (
        <code
          className={css({
            textStyle: 'small',
            borderRadius: 'lg',
            bg: 'surface-muted',
            paddingInline: '1',
            paddingBlock: '1',
            fontFamily: 'mono',
            // A real tool name is longer than the column at the table's minimum
            // width: wrap it instead of letting the fixed cell ellipsize it.
            whiteSpace: 'normal',
            overflowWrap: 'anywhere',
          })}
        >
          {row.tool_name}
        </code>
      ),
    },
    {
      key: 'call-id',
      title: t('invocations.invocationDetail.toolColumns.callId'),
      render: (row) => <MonoValue value={row.tool_call_id} className={css({ whiteSpace: 'normal' })} />,
    },
    {
      key: 'state',
      title: t('invocations.invocationDetail.toolColumns.state'),
      width: 132,
      render: (row) => <StateBadge state={row.state} />,
    },
    {
      key: 'side-effect',
      title: t('invocations.invocationDetail.toolColumns.sideEffect'),
      width: 148,
      render: (row) => <YesNoBadge value={row.side_effect} />,
    },
    {
      key: 'duration',
      title: t('invocations.invocationDetail.toolColumns.duration'),
      align: 'right',
      width: 100,
      render: (row) => formatDuration(row.duration_ms),
    },
    {
      key: 'created',
      title: t('invocations.invocationDetail.toolColumns.created'),
      width: 184,
      render: (row) => <TimeText value={row.created_at} />,
    },
  ];
  return (
    <TabContent count={invocation.tool_calls.length} message={t('invocations.invocationDetail.emptyToolCalls')}>
      <AuditRecords
        summaryKeys={['tool', 'created']}
        columns={TOOL_CALL_COLUMNS}
        data={invocation.tool_calls}
        rowKey={(row) => row.id}
        // A real tool name or provider call id wraps to two lines at this width,
        // not into an ellipsis.
        minTableWidth={970}
        expandedRender={(row) => (
          <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '3' } })}>
            <KvList
              items={[
                {
                  label: t('invocations.invocationDetail.toolColumns.error'),
                  value: <TextValue value={row.error_code} />,
                },
              ]}
            />
            {row.tool_name === 'send' ? <SendArgumentsSummary argumentsJson={row.arguments_json} /> : null}
            <div>
              <p className={css({ textStyle: 'small', color: 'text-muted', marginBlockEnd: '1' })}>
                {t('invocations.invocationDetail.toolCall.arguments')}
              </p>
              <JsonViewer value={row.arguments_json} />
            </div>
            <div>
              <p className={css({ textStyle: 'small', color: 'text-muted', marginBlockEnd: '1' })}>
                {t('invocations.invocationDetail.toolCall.result')}
              </p>
              {row.result_content ? (
                <ToolResult content={row.result_content} />
              ) : (
                <JsonViewer value={row.result_text} />
              )}
            </div>
          </div>
        )}
      />
    </TabContent>
  );
}
