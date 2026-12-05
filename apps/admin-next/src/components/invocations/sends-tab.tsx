import { css } from '@tuuject/koi-react/styled-system/css';
import type React from 'react';
import { useTranslation } from 'react-i18next';
import { type ColumnSpec, JsonViewer, MonoValue, StateBadge, TextValue, TimeText } from '@/components/business';
import { AuditRecords } from '@/components/invocations/audit-records';
import { isRoom, TabContent } from '@/components/invocations/shared';
import type { InvocationDetail, TelegramSendEntry } from '@/lib/api/invocations.ts';
import { kindLabel } from '@/lib/format';

/** The empty text names the platform the invocation ran on; Playground's rooms and Telegram keep theirs. */
function emptySendsKey(hostKind: string) {
  switch (hostKind) {
    case 'playground':
      return 'invocations.invocationDetail.emptyRoomSends';
    case 'discord':
      return 'invocations.invocationDetail.emptyDiscordSends';
    default:
      return 'invocations.invocationDetail.emptyTelegramSends';
  }
}

export function SendsTab({ invocation }: { readonly invocation: InvocationDetail }): React.ReactNode {
  const { t } = useTranslation();
  const room = isRoom(invocation.chat);
  const SEND_COLUMNS: readonly ColumnSpec<TelegramSendEntry>[] = [
    { key: 'kind', title: t('invocations.invocationDetail.sendColumns.kind'), render: (row) => kindLabel(row.kind) },
    {
      key: 'state',
      title: t('invocations.invocationDetail.sendColumns.state'),
      width: 132,
      render: (row) => <StateBadge state={row.state} />,
    },
    room
      ? {
          key: 'message',
          title: t('invocations.invocationDetail.sendColumns.roomMessage'),
          width: 144,
          render: (row) => (
            <TextValue
              value={row.room_seq === null ? null : `#${row.room_seq}`}
              className={css({ whiteSpace: 'normal' })}
            />
          ),
        }
      : {
          key: 'message',
          title:
            invocation.chat.host_kind === 'discord'
              ? t('invocations.invocationDetail.sendColumns.message')
              : t('invocations.invocationDetail.sendColumns.telegramMessage'),
          width: 144,
          render: (row) => (
            <TextValue
              value={row.telegram_message_id ?? row.message_no ?? null}
              className={css({ whiteSpace: 'normal' })}
            />
          ),
        },
    {
      key: 'tool-call',
      title: t('invocations.invocationDetail.sendColumns.toolCall'),
      width: 176,
      render: (row) => <MonoValue value={row.tool_call_id} className={css({ whiteSpace: 'normal' })} />,
    },
    {
      key: 'error',
      title: t('invocations.invocationDetail.sendColumns.error'),
      render: (row) => <TextValue value={row.error_code} className={css({ whiteSpace: 'normal' })} />,
    },
    {
      key: 'created',
      title: t('invocations.invocationDetail.sendColumns.created'),
      width: 184,
      render: (row) => <TimeText value={row.created_at} />,
    },
  ];
  return (
    <TabContent count={invocation.telegram_sends.length} message={t(emptySendsKey(invocation.chat.host_kind))}>
      <AuditRecords
        summaryKeys={['kind', 'message']}
        columns={SEND_COLUMNS}
        data={invocation.telegram_sends}
        rowKey={(row) => row.id}
        // The error code is free text beside a fixed timestamp; both need a full line.
        minTableWidth={960}
        expandedRender={(row) => (
          <div>
            <p className={css({ textStyle: 'small', color: 'text-muted', marginBlockEnd: '1' })}>
              {t('invocations.invocationDetail.requestPayload')}
            </p>
            <JsonViewer value={row.request_json} />
          </div>
        )}
      />
    </TabContent>
  );
}
