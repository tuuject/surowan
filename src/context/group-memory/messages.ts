import { sql } from 'drizzle-orm';
import type { HostKind } from '../../platform/im-host/identity.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import { escapeXml } from '../../platform/spoilers.ts';
import type { Orm } from '../../store/store.ts';
import { formatMessageTime } from '../builder/format.ts';
import { GROUP_MEMORY_BATCH_MAX_MESSAGES, GROUP_MEMORY_READ_MAX_MESSAGES } from './index.ts';

/**
 * Raw stored Telegram messages for group memory.
 *
 * Both the sleeping worker and `read_group_messages` read the current revision
 * (what the Chat currently shows), never an invocation snapshot: a memory may
 * summarize messages that never triggered an Invocation at all. Rows are
 * selected by message number so a memory's range means the same thing to
 * the model and to a human scrolling the Chat.
 */

export interface GroupMemoryMediaRow {
  readonly id: bigint;
  readonly kind: string;
  readonly mimeType: string | null;
  readonly width: bigint | null;
  readonly height: bigint | null;
}

export interface GroupMemoryMessageRow {
  readonly messageId: bigint;
  readonly messageNo: bigint;
  readonly sentAt: string;
  readonly receivedAt: string;
  readonly sentByBot: boolean;
  readonly threadId: bigint;
  readonly revisionId: bigint;
  readonly kind: string;
  readonly text: string | null;
  readonly caption: string | null;
  /** `senders.id`: the row a room's member token names. */
  readonly senderRowId: bigint | null;
  readonly senderHostId: bigint | null;
  readonly senderHostType: string | null;
  readonly senderName: string | null;
  readonly senderUsername: string | null;
  readonly media: readonly GroupMemoryMediaRow[];
}

interface RawRow {
  readonly message_id: bigint;
  readonly message_no: bigint;
  readonly sent_at: string;
  readonly received_at: string;
  readonly sent_by_bot: boolean;
  readonly message_thread_id: bigint;
  readonly revision_id: bigint;
  readonly kind: string;
  readonly text: string | null;
  readonly caption: string | null;
  readonly sender_row_id: bigint | null;
  readonly sender_host_id: bigint | null;
  readonly sender_host_type: string | null;
  readonly sender_name: string | null;
  readonly sender_username: string | null;
}

const SELECT_FIELDS = sql`
  SELECT m.id AS message_id, m.message_no, m.sent_at, m.received_at, m.sent_by_bot,
         v.message_thread_id,
         r.id AS revision_id, r.kind, r.text, r.caption,
         s.id AS sender_row_id, s.host_sender_id AS sender_host_id,
         s.host_sender_type AS sender_host_type,
         s.display_name AS sender_name, s.username AS sender_username
`;

/** Reads one message through the revision the Chat currently shows. */
const SELECT_ROWS = sql`${SELECT_FIELDS}
  FROM messages m
  JOIN conversations v ON v.id = m.conversation_id
  JOIN message_revisions r ON r.id = m.current_revision_id
  LEFT JOIN senders s ON s.id = r.sender_id
`;

/**
 * The same row, read from the sender side. The CROSS JOIN pins the order: left
 * to itself, SQLite prefers the Chat's history index and reads every message
 * of the Chat before filtering by sender. Starting from the sender index makes
 * a rare member cost that member's own messages, however large the Chat is.
 */
const FROM_SENDER = sql`
  FROM message_revisions r
  CROSS JOIN messages m ON m.id = r.message_id
  JOIN conversations v ON v.id = m.conversation_id
  LEFT JOIN senders s ON s.id = r.sender_id
`;

function withMedia(orm: Orm, rows: readonly RawRow[]): GroupMemoryMessageRow[] {
  const revisionIds = rows.map((row) => row.revision_id);
  const mediaByRevision = new Map<string, GroupMemoryMediaRow[]>();
  if (revisionIds.length > 0) {
    const mediaRows = orm.all<{
      revision_id: bigint;
      id: bigint;
      kind: string;
      mime_type: string | null;
      width: bigint | null;
      height: bigint | null;
    }>(
      sql`SELECT revision_id, id, kind, mime_type, width, height FROM media WHERE revision_id IN (${sql.join(
        revisionIds.map((id) => sql`${id}`),
        sql`, `,
      )}) ORDER BY id`,
    );
    for (const media of mediaRows) {
      const entry: GroupMemoryMediaRow = {
        id: media.id,
        kind: media.kind,
        mimeType: media.mime_type,
        width: media.width,
        height: media.height,
      };
      const key = media.revision_id.toString();
      const list = mediaByRevision.get(key);
      if (list === undefined) {
        mediaByRevision.set(key, [entry]);
      } else {
        list.push(entry);
      }
    }
  }
  return rows.map((row) => ({
    messageId: row.message_id,
    messageNo: row.message_no,
    sentAt: row.sent_at,
    receivedAt: row.received_at,
    sentByBot: row.sent_by_bot,
    threadId: row.message_thread_id,
    revisionId: row.revision_id,
    kind: row.kind,
    text: row.text,
    caption: row.caption,
    senderRowId: row.sender_row_id,
    senderHostId: row.sender_host_id,
    senderHostType: row.sender_host_type,
    senderName: row.sender_name,
    senderUsername: row.sender_username,
    media: mediaByRevision.get(row.revision_id.toString()) ?? [],
  }));
}

/**
 * A lane's unconsolidated messages: message numbers after `after` and, for a
 * backfill lane, at most `until` (inclusive). `until = null` is open-ended.
 */
export interface PendingRange {
  readonly after: bigint;
  readonly until: bigint | null;
}

function pendingCondition(chatId: bigint, range: PendingRange) {
  return range.until === null
    ? sql`m.chat_id = ${chatId} AND m.visible = 1 AND m.message_no > ${range.after}`
    : sql`m.chat_id = ${chatId} AND m.visible = 1 AND m.message_no > ${range.after}
          AND m.message_no <= ${range.until}`;
}

/** Pending messages of a lane, oldest first, bounded by one batch. */
export function loadPendingMessages(
  orm: Orm,
  chatId: bigint,
  range: PendingRange,
  limit = GROUP_MEMORY_BATCH_MAX_MESSAGES,
): GroupMemoryMessageRow[] {
  const rows = orm.all<RawRow>(
    sql`${SELECT_ROWS}
        WHERE ${pendingCondition(chatId, range)}
        ORDER BY m.message_no
        LIMIT ${BigInt(limit)}`,
  );
  return withMedia(orm, rows);
}

/** The newest pending message of a lane, used for the idle check. */
export function newestPendingMessage(orm: Orm, chatId: bigint, range: PendingRange): GroupMemoryMessageRow | undefined {
  const row = orm
    .all<RawRow>(
      sql`${SELECT_ROWS}
          WHERE ${pendingCondition(chatId, range)}
          ORDER BY m.message_no DESC
          LIMIT 1`,
    )
    .at(0);
  return row === undefined ? undefined : withMedia(orm, [row])[0];
}

/** How many messages a lane still has to consolidate (the panel's backlog). */
export function countPendingMessages(orm: Orm, chatId: bigint, range: PendingRange): number {
  return Number(
    orm
      .all<{ count: bigint }>(sql`SELECT count(*) AS count FROM messages m WHERE ${pendingCondition(chatId, range)}`)
      .at(0)?.count ?? 0n,
  );
}

/** The newest stored message number of a Chat, visible or not; 0 when it has none. */
export function newestMessageId(orm: Orm, chatId: bigint): bigint {
  return (
    orm.all<{ id: bigint | null }>(sql`SELECT max(message_no) AS id FROM messages WHERE chat_id = ${chatId}`).at(0)
      ?.id ?? 0n
  );
}

/** The newest stored message number sent before `before`, or undefined. */
export function lastMessageIdBefore(orm: Orm, chatId: bigint, before: string): bigint | undefined {
  return (
    orm
      .all<{ id: bigint | null }>(
        sql`SELECT max(message_no) AS id FROM messages WHERE chat_id = ${chatId} AND sent_at < ${before}`,
      )
      .at(0)?.id ?? undefined
  );
}

/** When a stored message was sent, for showing a cursor as a date. */
export function messageDate(orm: Orm, chatId: bigint, messageNo: bigint): string | null {
  return (
    orm
      .all<{ sent_at: string }>(
        sql`SELECT sent_at FROM messages WHERE chat_id = ${chatId} AND message_no = ${messageNo}`,
      )
      .at(0)?.sent_at ?? null
  );
}

/** Raw messages whose message numbers fall in the inclusive range. */
export function loadMessagesInRange(
  orm: Orm,
  chatId: bigint,
  firstMessageId: bigint,
  lastMessageId: bigint,
  limit = GROUP_MEMORY_READ_MAX_MESSAGES,
): GroupMemoryMessageRow[] {
  const rows = orm.all<RawRow>(
    sql`${SELECT_ROWS}
        WHERE m.chat_id = ${chatId} AND m.visible = 1
          AND m.message_no BETWEEN ${firstMessageId} AND ${lastMessageId}
        ORDER BY m.message_no
        LIMIT ${BigInt(limit)}`,
  );
  return withMedia(orm, rows);
}

/** What one member's message search filters on; the caller resolves the member row. */
export interface MemberMessageQuery {
  readonly senderRowId: bigint;
  /** Raw substrings; any one may match (`OR`). The query folds ASCII case. */
  readonly keywords: readonly string[];
  /** Inclusive lower bound of `sent_at`. */
  readonly since: string | undefined;
  /** Exclusive upper bound of `sent_at`. */
  readonly untilExclusive: string | undefined;
  readonly limit: number;
}

/**
 * Folds exactly the range SQLite's `lower()` folds: ASCII A–Z. Unicode
 * `toLowerCase()` would turn `Ärger` into `ärger` while `lower()` leaves the
 * stored text as `Ärger`, so a keyword would miss its own spelling.
 */
function foldAsciiCase(value: string): string {
  return value.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

/**
 * Escapes a LIKE pattern's own wildcards so a keyword searches for its literal
 * text. The caller binds the result and always declares `ESCAPE '\'`.
 */
function likePattern(keyword: string): string {
  return `%${foldAsciiCase(keyword).replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/**
 * One member's visible messages in one Chat, newest first.
 *
 * `message_id` is the insertion row id, and the sender index is ordered by it,
 * so the backward walk can stop at LIMIT instead of reading every message the
 * sender ever wrote and sorting it. Ingestion and both catch-up paths store
 * Telegram updates in update order (edits reuse the row), and Playground stores
 * room messages in room-sequence order, so this is the Chat's send order on
 * every normal path; a row stored later for an older message would be the one
 * exception, noted in the A3 report.
 */
export function loadMessagesBySender(orm: Orm, chatId: bigint, query: MemberMessageQuery): GroupMemoryMessageRow[] {
  const keywords =
    query.keywords.length === 0
      ? sql``
      : sql` AND (${sql.join(
          query.keywords.map(
            (keyword) =>
              sql`(lower(coalesce(r.text, '')) LIKE ${likePattern(keyword)} ESCAPE '\\'
                OR lower(coalesce(r.caption, '')) LIKE ${likePattern(keyword)} ESCAPE '\\')`,
          ),
          sql` OR `,
        )})`;
  const rows = orm.all<RawRow>(
    sql`${SELECT_FIELDS}${FROM_SENDER}
        WHERE r.sender_id = ${query.senderRowId}
          AND m.current_revision_id = r.id
          AND m.chat_id = ${chatId} AND m.visible = 1
          ${query.since === undefined ? sql`` : sql`AND m.sent_at >= ${query.since}`}
          ${query.untilExclusive === undefined ? sql`` : sql`AND m.sent_at < ${query.untilExclusive}`}
          ${keywords}
        ORDER BY r.message_id DESC
        LIMIT ${BigInt(query.limit)}`,
  );
  return withMedia(orm, rows);
}

/** What a transcript render needs: the Chat's clock, its host, and any authorized images. */
export interface GroupTranscriptOptions {
  readonly hostKind: HostKind;
  readonly timezone: string;
  readonly now: Date;
  /** Media rows this tool call authorized, by `media.id`; absent ones stay markers. */
  readonly imageRefs?: ReadonlyMap<bigint, string>;
  /**
   * Escape the user-controlled fields (display name, username, body) as XML
   * entities. A tool result sits inside an `<untrusted_*>` envelope, so a
   * member must not be able to close it from a name or a message. The
   * consolidation prompt and the Admin source view have no envelope and want
   * the literal text, so they pass false.
   */
  readonly escape: boolean;
}

/** One line per message, with the body indented so chat text cannot forge a header. */
export function renderGroupTranscript(rows: readonly GroupMemoryMessageRow[], options: GroupTranscriptOptions): string {
  if (rows.length === 0) {
    return 'No messages in this range.';
  }
  return rows.map((row) => renderMessage(row, options)).join('\n');
}

function renderMessage(row: GroupMemoryMessageRow, options: GroupTranscriptOptions): string {
  // Display names are Telegram-controlled: flatten them so no newline can start
  // a line outside the indented body, and escape them (with the body) so a
  // member cannot close the surrounding `<untrusted_*>` envelope from text.
  const name = (row.senderName ?? 'unknown').replace(/\s+/g, ' ').trim() || 'unknown';
  const who = options.escape ? escapeXml(name) : name;
  const usernameValue = row.senderUsername === null ? null : row.senderUsername.replace(/\s+/g, '');
  const username = usernameValue === null ? '' : ` @${options.escape ? escapeXml(usernameValue) : usernameValue}`;
  // The header carries only runtime-controlled tokens, in the same shape the
  // injected Context uses: message id, Chat-local time, the `you` / `service`
  // markers, the topic, and the member token `read_member_profile` accepts.
  const tokens = [row.messageNo.toString(), formatMessageTime(row.sentAt, options.timezone, options.now)];
  if (row.sentByBot) {
    tokens.push('you');
  }
  // A runtime-written service body (`joined the group`) reads like chat text,
  // so the header marks it where no member can type.
  if (row.kind === 'service') {
    tokens.push('service');
  }
  if (row.threadId !== 0n) {
    tokens.push(`topic:${row.threadId}`);
  }
  const member =
    row.senderRowId === null
      ? null
      : hostExecutionProfile(options.hostKind).memberToken({
          senderRowId: row.senderRowId,
          hostSenderId: row.senderHostId,
          hostSenderType: row.senderHostType,
        });
  if (member !== null) {
    tokens.push(member);
  }
  const media =
    row.media.length === 0
      ? ''
      : ` ${row.media
          .map((entry) => {
            const ref = options.imageRefs?.get(entry.id);
            return ref === undefined ? `[${entry.kind}]` : `[${entry.kind} ${ref}]`;
          })
          .join(' ')}`;
  const header = `[${tokens.join(' ')}] ${who}${username}${media}`;
  const content = row.text ?? row.caption;
  if (content === null || content.trim().length === 0) {
    return `${header}\n  [${row.kind}]`;
  }
  const body = options.escape ? escapeXml(content) : content;
  return [header, ...body.split('\n').map((line) => `  ${line}`)].join('\n');
}
