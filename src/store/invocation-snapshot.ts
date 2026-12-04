import { eq, sql } from 'drizzle-orm';
import { hostExecutionProfile, hostsWhere } from '../platform/host-profile.ts';
import type { HostKind } from '../platform/im-host/identity.ts';
import { rawFragmentReader } from '../platform/raw-fragments.ts';
import type { BusinessStore } from './store.ts';
import { invocationMessages, media } from './schema/index.ts';
import { hostKindsSql } from './host-scope.ts';

export interface MessageSnapshotRow {
  readonly message_id: bigint;
  readonly conversation_id: bigint;
  readonly message_thread_id: bigint;
  readonly revision_id: bigint;
  readonly message_no: bigint;
  readonly sent_at: string;
  readonly sent_by_bot: bigint;
  readonly revision_no: bigint;
  readonly kind: string;
  readonly text: string | null;
  readonly caption: string | null;
  readonly raw_fragment_json: string | null;
  readonly reply_to_message_id: bigint | null;
  readonly reply_snapshot_json: string | null;
  readonly forward_origin_json: string | null;
  readonly media_group_id: string | null;
  readonly sender_host_id: bigint | null;
  readonly sender_display_name: string | null;
  readonly sender_username: string | null;
  readonly sender_is_bot: bigint | null;
  readonly source_bucket_id: bigint | null;
}

/**
 * Freezes one invocation's model input: history (bounded by the per-chat
 * context cutoff) plus the bucket's current messages, each rendered as a
 * versioned JSON snapshot so later edits never mutate a running invocation.
 *
 * `append` continues the sequence numbering for a bucket attached to an
 * invocation that already has messages, keeping one batch per `source_bucket_id`
 * while `sequence_no` stays monotonic per invocation.
 */
export function snapshotInvocation(
  store: BusinessStore,
  historyMessages: number,
  invocationId: bigint,
  bucketId: bigint,
  conversationId: bigint,
  /** The conversation's host; raw fragments are read through its table entry. */
  host: HostKind,
  includeHistory: boolean,
  options: { readonly append?: boolean } = {},
): void {
  // History stops at the Conversation's context cutoff (`/cut_topic`), if one
  // exists: messages at or below the cutoff Telegram message ID never enter
  // a new invocation snapshot. Live bucket messages are unaffected. Messages
  // still collecting in another batch stay out too: that batch delivers them as
  // new later, and a run opened beside it (a receipt, a resume) would otherwise
  // show them twice, once as history and once as new.
  // This writer freezes the hosts whose messages arrive through Buckets, each
  // under its own snapshot format (see `insertSnapshot`). A room's messages are
  // frozen by the Playground release path, so rows of a release host stay out of
  // both reads here.
  const snapshotHosts = hostsWhere((profile) => profile.intake === 'bucket');
  const history = includeHistory
    ? store.orm
        .all<MessageSnapshotRow>(
          sql`SELECT m.id AS message_id, m.conversation_id, v.message_thread_id,
                r.id AS revision_id, m.message_no, m.sent_at, m.sent_by_bot,
                r.revision_no, r.kind, r.text, r.caption, r.raw_fragment_json, r.reply_to_message_id, r.reply_snapshot_json,
                r.forward_origin_json, r.media_group_id, s.host_sender_id AS sender_host_id,
                s.display_name AS sender_display_name, s.username AS sender_username, s.is_bot AS sender_is_bot,
                NULL AS source_bucket_id
         FROM messages m
         JOIN conversations v ON v.id = m.conversation_id
         JOIN message_revisions r ON r.id = m.current_revision_id
         LEFT JOIN senders s ON s.id = r.sender_id
         WHERE m.conversation_id = ${conversationId} AND m.visible = 1 AND ${hostKindsSql('m.host_kind', snapshotHosts)}
           AND m.message_no > COALESCE(
             (SELECT message_no FROM conversation_context_cutoffs WHERE conversation_id = m.conversation_id), -1)
           AND NOT EXISTS (SELECT 1 FROM bucket_messages bm WHERE bm.bucket_id = ${bucketId} AND bm.message_id = m.id)
           AND m.id NOT IN (
             SELECT pending.message_id FROM bucket_messages pending
             JOIN buckets pb ON pb.id = pending.bucket_id
             WHERE pb.conversation_id = ${conversationId} AND pb.state = 'collecting')
         ORDER BY m.sent_at DESC, m.message_no DESC
         LIMIT ${BigInt(historyMessages)}`,
        )
        .reverse()
    : [];
  const current = store.orm.all<MessageSnapshotRow>(
    sql`SELECT m.id AS message_id, m.conversation_id, v.message_thread_id,
            r.id AS revision_id, m.message_no, m.sent_at, m.sent_by_bot,
            r.revision_no, r.kind, r.text, r.caption, r.raw_fragment_json, r.reply_to_message_id, r.reply_snapshot_json,
            r.forward_origin_json, r.media_group_id, s.host_sender_id AS sender_host_id,
            s.display_name AS sender_display_name, s.username AS sender_username, s.is_bot AS sender_is_bot,
            bm.source_bucket_id
       FROM bucket_messages bm
       JOIN messages m ON m.id = bm.message_id
       JOIN conversations v ON v.id = m.conversation_id
       JOIN message_revisions r ON r.id = m.current_revision_id
       LEFT JOIN senders s ON s.id = r.sender_id
       WHERE bm.bucket_id = ${bucketId} AND ${hostKindsSql('m.host_kind', snapshotHosts)} ORDER BY bm.sequence_no`,
  );
  let sequence = options.append === true ? nextSequence(store, invocationId) : 1n;
  for (const message of history) {
    insertSnapshot(store, invocationId, message, 'history', sequence, host);
    sequence += 1n;
  }
  for (const message of current) {
    insertSnapshot(store, invocationId, message, 'new', sequence, host);
    sequence += 1n;
  }
}

function nextSequence(store: BusinessStore, invocationId: bigint): bigint {
  return (
    store.orm
      .all<{ value: bigint }>(
        sql`SELECT COALESCE(MAX(sequence_no), 0) + 1 AS value FROM invocation_messages WHERE invocation_id = ${invocationId}`,
      )
      .at(0)?.value ?? 1n
  );
}

function insertSnapshot(
  store: BusinessStore,
  invocationId: bigint,
  message: MessageSnapshotRow,
  section: 'history' | 'new',
  sequence: bigint,
  host: HostKind,
): void {
  const mediaRows = store.orm
    .select({
      id: media.id,
      kind: media.kind,
      fileUniqueId: media.fileUniqueId,
      mimeType: media.mimeType,
      width: media.width,
      height: media.height,
    })
    .from(media)
    .where(eq(media.revisionId, message.revision_id))
    .orderBy(media.id)
    .all()
    .map((entry) => ({
      id: entry.id.toString(),
      kind: entry.kind,
      file_unique_id: entry.fileUniqueId,
      mime_type: entry.mimeType,
      width: entry.width?.toString() ?? null,
      height: entry.height?.toString() ?? null,
    }));
  // Formatting is recovered from the raw fragment the revision already keeps,
  // because the adapter stores only the body text: the snapshot body is its
  // Markdown, and spoiler spans and media slots ride along only when present,
  // so an unformatted message keeps producing the same snapshot as before.
  const replySnapshot: unknown = message.reply_snapshot_json === null ? null : JSON.parse(message.reply_snapshot_json);
  const body = rawFragmentReader(host).body(message.raw_fragment_json, {
    text: message.text,
    caption: message.caption,
    reply_snapshot: replySnapshot,
    mediaCount: mediaRows.length,
  });
  const snapshot = JSON.stringify({
    message_id: message.message_no.toString(),
    message_thread_id: message.message_thread_id.toString(),
    telegram_date: message.sent_at,
    sent_by_bot: message.sent_by_bot === 1n,
    revision: message.revision_no.toString(),
    sender: {
      id: message.sender_host_id?.toString() ?? null,
      name: message.sender_display_name,
      username: message.sender_username,
      // Only where the host's platform classifies bots itself, and only for one: every other
      // host's snapshots are written exactly as before.
      ...(hostExecutionProfile(host).botSenderMarker && message.sender_is_bot === 1n ? { is_bot: true } : {}),
    },
    kind: message.kind,
    text: body.text,
    caption: body.caption,
    ...(body.match_text === undefined ? {} : { match_text: body.match_text }),
    ...(body.spoilers === undefined ? {} : { spoilers: body.spoilers }),
    ...(body.media_slots === undefined ? {} : { media_slots: body.media_slots }),
    reply_to_message_id: message.reply_to_message_id?.toString() ?? null,
    reply_snapshot: replySnapshot,
    forward_origin: message.forward_origin_json === null ? null : JSON.parse(message.forward_origin_json),
    media_group_id: message.media_group_id,
    media: mediaRows,
  });
  store.orm
    .insert(invocationMessages)
    .values({
      invocationId,
      messageId: message.message_id,
      revisionId: message.revision_id,
      section,
      sequenceNo: sequence,
      sourceBucketId: message.source_bucket_id,
      snapshotJson: snapshot,
      // Named, never left to the column default: the default is Telegram's, and a
      // snapshot read back under another host's format is refused.
      snapshotFormat: hostExecutionProfile(host).snapshotFormat,
    })
    .run();
}
