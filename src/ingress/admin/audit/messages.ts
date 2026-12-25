import { and, eq, type SQL, sql } from 'drizzle-orm';
import { hostsWhere } from '../../../platform/host-profile.ts';
import { AdminQueryError, bit, num } from '../../../store/admin-query/common.ts';
import { chatIdentityFields, parseNativeHostScope } from '../../../store/admin-query/hosts.ts';
import {
  escapeLike,
  idSnapshot,
  type ListQuery,
  MAX_SEARCH_LENGTH,
  type Page,
  parseWindow,
  snapshotCounts,
  snapshotPage,
  whereSql,
} from '../../../store/admin-query/listing.ts';
import { hostKindsSql } from '../../../store/host-scope.ts';
import { media, mediaAnalyses, messageRevisions, messages, senders } from '../../../store/schema/index.ts';
import type { Orm } from '../../../store/store.ts';

interface MessageListRow {
  readonly id: bigint;
  readonly telegram_message_id: bigint;
  /** The Discord message id behind the number; NULL on every other host. */
  readonly discord_message_id: bigint | null;
  readonly telegram_date: string;
  readonly received_at: string;
  readonly visible: bigint;
  readonly sent_by_bot: bigint;
  readonly chat_host_kind: string;
  readonly host_chat_id: bigint;
  readonly chat_type: string;
  readonly chat_title: string | null;
  readonly message_thread_id: bigint;
  readonly revision_no: bigint | null;
  readonly kind: string | null;
  readonly text: string | null;
  readonly caption: string | null;
  readonly reply_to_message_id: bigint | null;
  readonly media_group_id: string | null;
  readonly sender_display_name: string | null;
  readonly sender_host_id: bigint | null;
  readonly sender_host_type: string | null;
  readonly sender_username: string | null;
  readonly sender_is_bot: bigint | null;
  readonly revision_count: bigint;
  readonly media_count: bigint;
}

/**
 * The message audit surface reports the chats that have an id of their own: it
 * renders chat ids, message numbers and sender ids directly. Virtual rooms have
 * none of those, so these queries state the hosts they speak instead of reading
 * an id that a virtual row does not have. Invocations are host-neutral and carry
 * the host in their chat summary instead.
 */
const NATIVE_HOSTS = hostKindsSql(
  'ch.host_kind',
  hostsWhere((profile) => profile.chatSource === 'config'),
);

const MESSAGE_FROM = sql`FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       JOIN chats ch ON ch.id = m.chat_id
       LEFT JOIN message_revisions r ON r.id = m.current_revision_id
       LEFT JOIN senders sd ON sd.id = r.sender_id
       LEFT JOIN discord_message_numbers dn ON dn.chat_id = m.chat_id AND dn.message_no = m.message_no`;

const MESSAGE_SELECT = sql`SELECT m.id, m.message_no AS telegram_message_id, dn.discord_message_id, m.sent_at AS telegram_date, m.received_at, m.visible, m.sent_by_bot,
              ch.host_kind AS chat_host_kind, ch.host_chat_id, ch.type AS chat_type, ch.title AS chat_title, c.message_thread_id,
              r.revision_no, r.kind, r.text, r.caption, r.reply_to_message_id, r.media_group_id,
              sd.display_name AS sender_display_name, sd.host_sender_id AS sender_host_id,
              sd.host_sender_type AS sender_host_type, sd.username AS sender_username, sd.is_bot AS sender_is_bot,
              (SELECT COUNT(*) FROM message_revisions mr WHERE mr.message_id = m.id) AS revision_count,
              (SELECT COUNT(*) FROM media md WHERE md.revision_id = m.current_revision_id) AS media_count
       ${MESSAGE_FROM}`;

/**
 * The tables the listing's filters read: `chats` for the host, plus the current
 * revision when a search reads its text. The total and the choice of a page
 * read only these. Every other join of MESSAGE_FROM matches exactly one row per
 * message (a NOT NULL foreign key, or a LEFT JOIN on a unique key), so it
 * cannot change which messages match.
 *
 * The database is never ANALYZEd, and without statistics SQLite plans the full
 * MESSAGE_SELECT chats-first: it joined four more tables and ran both
 * subqueries for every stored message of the host before sorting out one page,
 * seconds on a million messages, and the total paid the same joins again. On
 * these tables alone both read the covering `messages_chat_message_no_key`
 * index, the page sorts bare ids, and MESSAGE_SELECT decorates only the rows
 * it returns.
 */
const FILTER_FROM = sql`FROM messages m JOIN chats ch ON ch.id = m.chat_id`;
const SEARCH_FILTER_FROM = sql`${FILTER_FROM} LEFT JOIN message_revisions r ON r.id = m.current_revision_id`;

/**
 * The number a message carries and where it is frozen: `telegram_message_id` is
 * Telegram's own id and stays null on any other host, whose number is
 * `message_no` (the chat's own count), with the platform's id beside it when the
 * host has one distinct from the number.
 */
function messageNumbers(row: MessageListRow): Record<string, string | null> {
  const number = row.telegram_message_id.toString();
  return {
    telegram_message_id: row.chat_host_kind === 'telegram' ? number : null,
    message_no: number,
    ...(row.discord_message_id === null ? {} : { discord_message_id: row.discord_message_id.toString() }),
  };
}

function messageChat(row: MessageListRow): Record<string, unknown> {
  return {
    ...chatIdentityFields(row.chat_host_kind, row.host_chat_id),
    type: row.chat_type,
    title: row.chat_title,
    message_thread_id: Number(row.message_thread_id),
  };
}

/** The frozen `telegram_*` pair holds a Telegram sender only; the host's own id and kind travel beside it. */
function senderIdentity(
  hostKind: string,
  hostId: bigint | null,
  hostType: string | null,
): Record<string, string | null> {
  const telegram = hostKind === 'telegram';
  return {
    telegram_id: telegram ? (hostId?.toString() ?? null) : null,
    telegram_type: telegram ? hostType : null,
    host_sender_id: hostId?.toString() ?? null,
    host_sender_type: hostType,
  };
}

export function listMessages(orm: Orm, query: ListQuery): Page<Record<string, unknown>> {
  const window = parseWindow(query);
  const snapshot = idSnapshot(orm, messages.id, sql`m.id`, query.as_of);
  const conditions: SQL[] = [NATIVE_HOSTS];
  // Telegram's chats unless `?host=` names another host; `?chat=` is a chat of that host.
  const scope = parseNativeHostScope(query);
  conditions.push(sql`ch.host_kind = ${scope.hostKind}`);
  if (scope.hostChatId !== undefined) {
    conditions.push(sql`ch.host_chat_id = ${scope.hostChatId}`);
  }
  let from = FILTER_FROM;
  if (query.search !== undefined && query.search !== null && query.search.length > 0) {
    if (query.search.length > MAX_SEARCH_LENGTH) {
      throw new AdminQueryError('invalid_search', 'Search text is too long');
    }
    const like = escapeLike(query.search);
    conditions.push(sql`(r.text LIKE ${like} ESCAPE '\\' OR r.caption LIKE ${like} ESCAPE '\\')`);
    from = SEARCH_FILTER_FROM;
  }
  const counts = snapshotCounts(snapshot);
  const [count] = orm.all<{ readonly total: unknown; readonly fresh: unknown }>(
    sql`SELECT ${counts.total} AS total, ${counts.fresh} AS fresh ${from} ${whereSql(conditions)}`,
  );
  const page = sql`SELECT m.id ${from} ${whereSql([...conditions, snapshot.within])} ORDER BY m.id DESC LIMIT ${BigInt(window.limit)} OFFSET ${BigInt(window.offset)}`;
  const rows = orm.all<MessageListRow>(sql`${MESSAGE_SELECT} WHERE m.id IN (${page}) ORDER BY m.id DESC`);
  const items = rows.map((row) => ({
    id: row.id.toString(),
    ...messageNumbers(row),
    telegram_date: row.telegram_date,
    received_at: row.received_at,
    visible: bit(row.visible),
    sent_by_bot: bit(row.sent_by_bot),
    chat: messageChat(row),
    revision_no: num(row.revision_no),
    kind: row.kind,
    text: row.text,
    caption: row.caption,
    reply_to_message_id: row.reply_to_message_id === null ? null : row.reply_to_message_id.toString(),
    media_group_id: row.media_group_id,
    sender:
      row.sender_display_name === null
        ? null
        : {
            display_name: row.sender_display_name,
            ...senderIdentity(row.chat_host_kind, row.sender_host_id, row.sender_host_type),
            username: row.sender_username,
            is_bot: bit(row.sender_is_bot),
          },
    revision_count: Number(row.revision_count),
    media_count: Number(row.media_count),
  }));
  return snapshotPage(items, count, window, snapshot);
}

export function getMessage(orm: Orm, id: bigint): Record<string, unknown> | null {
  const message = orm.all<MessageListRow>(sql`${MESSAGE_SELECT} WHERE m.id = ${id} AND ${NATIVE_HOSTS}`).at(0);
  if (message === undefined) {
    return null;
  }
  const revisionRows = orm
    .select({
      id: messageRevisions.id,
      revisionNo: messageRevisions.revisionNo,
      kind: messageRevisions.kind,
      text: messageRevisions.text,
      caption: messageRevisions.caption,
      replyToMessageId: messageRevisions.replyToMessageId,
      replySnapshotJson: messageRevisions.replySnapshotJson,
      forwardOriginJson: messageRevisions.forwardOriginJson,
      mediaGroupId: messageRevisions.mediaGroupId,
      serviceJson: messageRevisions.serviceJson,
      createdAt: messageRevisions.createdAt,
      senderDisplayName: senders.displayName,
      senderHostId: senders.hostSenderId,
      senderHostType: senders.hostSenderType,
      senderUsername: senders.username,
    })
    .from(messageRevisions)
    .leftJoin(senders, eq(messageRevisions.senderId, senders.id))
    .where(eq(messageRevisions.messageId, id))
    .orderBy(messageRevisions.revisionNo)
    .all();
  const mediaRows = orm
    .select({
      id: media.id,
      revisionId: media.revisionId,
      kind: media.kind,
      fileUniqueId: media.fileUniqueId,
      mimeType: media.mimeType,
      fileSize: media.fileSize,
      width: media.width,
      height: media.height,
      analysisState: mediaAnalyses.state,
      analysisDescription: mediaAnalyses.description,
    })
    .from(media)
    .innerJoin(messageRevisions, eq(media.revisionId, messageRevisions.id))
    .leftJoin(
      mediaAnalyses,
      and(eq(mediaAnalyses.fileUniqueId, media.fileUniqueId), eq(mediaAnalyses.state, 'success')),
    )
    .where(eq(messageRevisions.messageId, id))
    .orderBy(media.id)
    .all();
  return {
    id: message.id.toString(),
    ...messageNumbers(message),
    telegram_date: message.telegram_date,
    received_at: message.received_at,
    visible: bit(message.visible),
    sent_by_bot: bit(message.sent_by_bot),
    chat: messageChat(message),
    revisions: revisionRows.map((row) => ({
      id: row.id.toString(),
      revision_no: Number(row.revisionNo),
      kind: row.kind,
      text: row.text,
      caption: row.caption,
      reply_to_message_id: row.replyToMessageId === null ? null : row.replyToMessageId.toString(),
      reply_snapshot_json: row.replySnapshotJson,
      forward_origin_json: row.forwardOriginJson,
      media_group_id: row.mediaGroupId,
      service_json: row.serviceJson,
      created_at: row.createdAt,
      sender:
        row.senderDisplayName === null
          ? null
          : {
              display_name: row.senderDisplayName,
              ...senderIdentity(message.chat_host_kind, row.senderHostId, row.senderHostType),
              username: row.senderUsername,
            },
    })),
    media: mediaRows.map((row) => ({
      id: row.id.toString(),
      revision_id: row.revisionId.toString(),
      kind: row.kind,
      file_unique_id: row.fileUniqueId,
      mime_type: row.mimeType,
      file_size: num(row.fileSize),
      width: num(row.width),
      height: num(row.height),
      analysis_state: row.analysisState,
      analysis_description: row.analysisDescription,
    })),
  };
}
