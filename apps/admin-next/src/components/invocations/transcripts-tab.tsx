import { css } from '@tuuject/koi-react/styled-system/css';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import {
  type ColumnSpec,
  CopyableIdentity,
  IdentityText,
  JsonViewer,
  KvList,
  LazyDetails,
  MonoValue,
  PrivateReasoningTag,
  TimeText,
} from '@/components/business';
import { AuditRecords } from '@/components/invocations/audit-records';
import { isRoom, MessageRecordLink, RoleBadge, SectionBadge, TabContent } from '@/components/invocations/shared';
import type { ContextMessageEntry } from '@/lib/api/contexts.ts';
import type { AgentMessageEntry, InvocationDetail } from '@/lib/api/invocations.ts';
import { objectField, parseJsonObject, stringField } from '@/lib/timeline';
import { ToolResult } from './tool-result';

export function AgentMessageBody({ row }: { readonly row: AgentMessageEntry }): React.ReactNode {
  const { t } = useTranslation();
  return (
    <div className={css({ minWidth: '0', '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
      {row.thinking_text.length > 0 && row.role === 'assistant' ? (
        <LazyDetails summary={t('invocations.invocationDetail.agent.thinkingLabel')}>
          <p className={css({ textStyle: 'body', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' })}>
            {row.thinking_text}
          </p>
        </LazyDetails>
      ) : null}
      {row.result_content ? (
        <ToolResult content={row.result_content} />
      ) : row.text.length === 0 ? (
        <p className={css({ textStyle: 'body', color: 'text-muted' })}>
          {t('invocations.invocationDetail.agent.noText')}
        </p>
      ) : (
        <p className={css({ textStyle: 'body', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' })}>{row.text}</p>
      )}
    </div>
  );
}

export function AgentTranscriptTab({ invocation }: { readonly invocation: InvocationDetail }): React.ReactNode {
  const { t } = useTranslation();
  const AGENT_COLUMNS: readonly ColumnSpec<AgentMessageEntry>[] = [
    {
      key: 'sequence',
      title: t('invocations.invocationDetail.agentColumns.sequence'),
      align: 'right',
      width: 60,
      render: (row) => String(row.sequence_no),
    },
    {
      key: 'role',
      title: t('invocations.invocationDetail.agentColumns.role'),
      width: 200,
      render: (row) => (
        <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
          <RoleBadge role={row.role} />
          {row.role === 'assistant' ? <PrivateReasoningTag /> : null}
        </div>
      ),
    },
    {
      key: 'text',
      title: t('invocations.invocationDetail.agentColumns.text'),
      render: (row) => <AgentMessageBody row={row} />,
    },
    {
      key: 'created',
      title: t('invocations.invocationDetail.agentColumns.created'),
      width: 184,
      render: (row) => <TimeText value={row.created_at} />,
    },
  ];
  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '3' } })}>
      <TabContent
        count={invocation.agent_messages.length}
        message={t('invocations.invocationDetail.emptyAgentMessages')}
      >
        <AuditRecords
          // The transcript is one wide text column: it stays a table until the
          // column gets too narrow to hold a readable line.
          minTableWidth={820}
          summaryKeys={['role', 'sequence']}
          columns={AGENT_COLUMNS}
          data={invocation.agent_messages}
          rowKey={(row) => String(row.sequence_no)}
          // The message body is the record here, so the narrow row shows it
          // outright instead of hiding it behind a disclosure.
          narrowRow={(row) => (
            <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
              <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
                <RoleBadge role={row.role} />
                {row.role === 'assistant' ? <PrivateReasoningTag /> : null}
              </div>
              <AgentMessageBody row={row} />
              <div className={css({ display: 'flex', flexWrap: 'wrap', columnGap: '2', textStyle: 'small' })}>
                <TimeText value={row.created_at} className={css({ color: 'text-muted' })} />
                <span className={css({ color: 'text-muted' })}>
                  {t('invocations.invocationDetail.agentColumns.sequence')} {row.sequence_no}
                </span>
              </div>
            </div>
          )}
        />
      </TabContent>
    </div>
  );
}

export function FrozenContextTab({ invocation }: { readonly invocation: InvocationDetail }): React.ReactNode {
  const { t } = useTranslation();
  const room = isRoom(invocation.chat);
  const senderOf = (row: ContextMessageEntry) => objectField(parseJsonObject(row.snapshot_json), 'sender');
  const senderName = (row: ContextMessageEntry) => {
    const sender = senderOf(row);
    return stringField(sender, 'name') ?? stringField(sender, 'username');
  };
  const senderValue = (row: ContextMessageEntry) => stringField(senderOf(row), room ? 'ref' : 'id');
  const senderLabel = room ? t('invocations.invocationDetail.roomMemberRef') : t('common.telegramSenderId');
  const CONTEXT_COLUMNS: readonly ColumnSpec<ContextMessageEntry>[] = [
    {
      key: 'section',
      title: t('invocations.invocationDetail.contextColumns.section'),
      width: 200,
      render: (row) => <SectionBadge section={row.section} />,
    },
    {
      key: 'sequence',
      title: t('invocations.invocationDetail.contextColumns.sequence'),
      align: 'right',
      width: 60,
      render: (row) => String(row.sequence_no),
    },
    {
      key: 'message',
      title: t('invocations.invocationDetail.contextColumns.message'),
      width: 144,
      render: (row) => (
        <span className={css({ whiteSpace: 'normal' })}>
          <MessageRecordLink
            chat={invocation.chat}
            messageId={row.message_id}
            className={css({
              textStyle: 'small',
              fontFamily: 'mono',
              wordBreak: 'break-all',
              textUnderlineOffset: '4px',
              _hover: { textDecorationLine: 'underline' },
            })}
          >
            {row.message_id}
          </MessageRecordLink>
        </span>
      ),
    },
    {
      key: 'sender',
      title: t('invocations.invocationDetail.contextColumns.sender'),
      render: (row) => <CopyableIdentity name={senderName(row)} value={senderValue(row)} label={senderLabel} />,
    },
    {
      key: 'omitted',
      title: t('invocations.invocationDetail.contextColumns.omittedBefore'),
      align: 'right',
      width: 150,
      render: (row) => String(row.omitted_before),
    },
  ];
  return (
    <TabContent
      count={invocation.context_messages.length}
      message={t('invocations.invocationDetail.emptyContextMessages')}
    >
      <AuditRecords
        summaryKeys={['sender', 'message', 'section']}
        // The summary is a native <summary>, so it holds text only: the copy
        // button and the record link move into the record body, still present
        // for every row.
        summaryText={{
          sender: (row) => <IdentityText name={senderName(row)} value={senderValue(row)} />,
          message: (row) => row.message_id,
        }}
        columns={CONTEXT_COLUMNS}
        data={invocation.context_messages}
        rowKey={(row) => `${row.section}-${row.sequence_no}`}
        expandedRender={(row) => (
          <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '3' } })}>
            <KvList
              className={css({ md: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } })}
              items={[
                {
                  label: t('invocations.invocationDetail.contextColumns.revision'),
                  value: <MonoValue value={row.revision_id} />,
                },
              ]}
            />
            <div>
              <p className={css({ textStyle: 'small', color: 'text-muted', marginBlockEnd: '1' })}>
                {t('invocations.invocationDetail.snapshot')}
              </p>
              <JsonViewer value={row.snapshot_json} />
            </div>
          </div>
        )}
      />
    </TabContent>
  );
}
