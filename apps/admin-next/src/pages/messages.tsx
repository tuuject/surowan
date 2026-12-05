import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChatFilter,
  ChatLabel,
  type ColumnSpec,
  CopyableValue,
  HostSelectField,
  ListPageHeader,
  ListSearchForm,
  QueryTextField,
  SnapshotList,
  TableShell,
  TimeText,
  ToneBadge,
} from '@/components/business';
import { AppLink } from '@/components/router-links';
import type { MessageListItem } from '@/lib/api/messages.ts';
import { formatNumber, kindLabel } from '@/lib/format';
import { senderHostId, senderIdLabelKey } from '@/lib/host';
import { chatQuery, optionalQuery, useListQuery } from '@/lib/list-query';
import { messagesQuery } from '@/lib/queries';

const EMPTY_FILTERS = { search: '', chat: '', host: '' };

/** Text or caption; non-text kinds carry a neutral kind badge so a sticker row isn't just a dash. */
function MessageCell({ row }: { readonly row: MessageListItem }): ReactElement {
  const body = row.text ?? row.caption;
  const showKind = row.kind !== null && row.kind !== 'text';
  if (body === null && !showKind) {
    return <span className={css({ color: 'text-muted' })}>—</span>;
  }
  return (
    <div className={css({ display: 'flex', minWidth: '0', alignItems: 'flex-start', gap: '2' })}>
      {showKind && row.kind !== null ? <ToneBadge tone="neutral">{kindLabel(row.kind)}</ToneBadge> : null}
      {body === null ? null : (
        <p className={css({ margin: '0', lineClamp: '2', whiteSpace: 'normal', overflowWrap: 'anywhere' })}>{body}</p>
      )}
    </div>
  );
}

export default function MessagesPage(): ReactElement {
  const { t } = useTranslation();
  const query = useListQuery(EMPTY_FILTERS);
  const { search, chat, host } = query.value;
  const filters = useMemo(
    () => ({ search: optionalQuery(search), chat: chatQuery(chat, host), host: optionalQuery(host) }),
    [search, chat, host],
  );
  // The list shows one platform at a time; Telegram's id column is its own message id, Discord's is the channel's number.
  const discord = host === 'discord';

  const COLUMNS: readonly ColumnSpec<MessageListItem>[] = [
    {
      key: 'id',
      title: t('invocations.messages.columns.id'),
      width: 88,
      skeleton: '1024',
      render: (row) => (
        <AppLink to="/messages/$messageId" params={{ messageId: row.id }}>
          {row.id}
        </AppLink>
      ),
    },
    {
      key: 'chat',
      title: t('invocations.messages.columns.chat'),
      render: (row) => (
        <div className={css({ minWidth: '0' })}>
          <div className={css({ truncate: true })}>
            <ChatLabel chat={row.chat} />
          </div>
          <div
            className={css({
              display: 'flex',
              gap: '2',
              minWidth: '0',
              overflow: 'hidden',
              textStyle: 'small',
              color: 'text-muted',
            })}
          >
            <span>{row.chat.type}</span>
            {row.chat.message_thread_id === 0 ? null : (
              <span>{t('invocations.invocations.topicLabel', { id: row.chat.message_thread_id })}</span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'sender',
      title: t('invocations.messages.columns.sender'),
      render: (row) =>
        row.sender === null ? (
          row.sent_by_bot ? (
            <ToneBadge tone="neutral">bot</ToneBadge>
          ) : (
            <span className={css({ color: 'text-muted' })}>—</span>
          )
        ) : (
          <div className={css({ minWidth: '0', '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
            <div
              className={css({ display: 'flex', minWidth: '0', overflow: 'hidden', alignItems: 'center', gap: '2' })}
            >
              <span className={css({ overflowWrap: 'anywhere' })}>{row.sender.display_name}</span>
              {row.sender.is_bot === true ? <ToneBadge tone="neutral">bot</ToneBadge> : null}
            </div>
            <CopyableValue
              label={t(senderIdLabelKey(row.chat.host_kind, row.sender.telegram_type))}
              value={senderHostId(row.sender)}
            />
          </div>
        ),
    },
    {
      key: 'text',
      title: t('invocations.messages.columns.message'),
      render: (row) => <MessageCell row={row} />,
    },
    {
      key: 'revision_count',
      title: t('invocations.messages.columns.revisions'),
      align: 'right',
      width: 88,
      render: (row) => formatNumber(row.revision_count),
    },
    {
      key: 'media_count',
      title: t('invocations.messages.columns.media'),
      align: 'right',
      width: 80,
      render: (row) => formatNumber(row.media_count),
    },
    {
      key: 'message_no',
      title: discord ? t('invocations.messages.columns.messageNo') : t('invocations.messages.columns.telegramId'),
      width: 136,
      render: (row) => row.message_no,
    },
    {
      key: 'received_at',
      title: t('invocations.messages.columns.received'),
      width: 184,
      skeleton: '2026-01-18 10:58:15',
      render: (row) => <TimeText value={row.received_at} />,
    },
  ];

  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}>
      <ListPageHeader title={t('layout.nav.messages')} />
      <ListSearchForm value={query.value} emptyValue={EMPTY_FILTERS} onSearch={query.apply}>
        {({ draft, change }) => (
          <>
            <QueryTextField
              label={t('invocations.messages.searchPlaceholder')}
              value={draft.search}
              onChange={(search) => change({ search })}
            />
            <HostSelectField value={draft.host} onChange={(host) => change({ host, chat: '' })} />
            <ChatFilter value={draft.chat} host={draft.host} onChange={(chat) => change({ chat })} />
          </>
        )}
      </ListSearchForm>
      <SnapshotList
        factory={messagesQuery}
        filters={filters}
        renderItems={(items, { loading }) => (
          <TableShell
            columns={COLUMNS}
            data={items}
            rowKey={(row) => row.id}
            loading={loading}
            // The sender cell pairs a translated ID label with a monospace id; the floor keeps both on their line.
            minWidth={1040}
            emptyText={t('invocations.messages.empty.title')}
            emptyDescription={t('invocations.messages.empty.description')}
          />
        )}
      />
    </div>
  );
}
