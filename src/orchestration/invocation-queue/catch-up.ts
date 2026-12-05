import { type SQL, sql } from 'drizzle-orm';
import { completeAgentSettings, resolveAgentSettings } from '../../platform/config/resolve.ts';
import { hostIntakeSettings, resolveChatConfig } from '../../platform/config/index.ts';
import type { BotIdentity } from '../../platform/im-host/cues.ts';
import { forHost, type PerHost } from '../../platform/per-host.ts';
import { type HostKind, parseHostKind } from '../../platform/im-host/identity.ts';
import { hostExecutionProfile, hostsWhere } from '../../platform/host-profile.ts';
import { type ExplicitTrigger, matchTriggerKind } from '../../platform/participation.ts';
import { rawFragmentReader } from '../../platform/raw-fragments.ts';
import { isConversationActive } from '../../store/participation.ts';
import { bucketMessages, buckets } from '../../store/schema/index.ts';
import { hostKindsSql } from '../../store/host-scope.ts';
import { isChatPaused } from '../../store/store.ts';
import {
  enqueueBucketInvocation,
  type InvocationQueueDeps,
  logSleepingSkip,
  markBucketSkipped,
  proactiveAllows,
  sleepUntilFor,
} from './shared.ts';

interface CatchUpMessageRow {
  readonly raw_fragment_json: string;
  readonly eligible_human: bigint;
  readonly id: bigint;
  readonly conversation_id: bigint;
  readonly chat_id: bigint;
  readonly telegram_chat_id: bigint;
  readonly host_kind: string;
  readonly chat_type: string;
  readonly telegram_message_id: bigint;
  readonly telegram_date: string;
}

/**
 * One catch-up batch turn into buckets and queued invocations.
 *
 * Both catch-up paths share this step so their gates (chat removed, agent
 * unconfigured, paused, sleeping, participation, proactive reply) cannot
 * drift: the cold path selects messages by the drain marker, the runtime path
 * by the window of one live backlog pass.
 */
export function finishRuntimeCatchUpQueue(
  deps: InvocationQueueDeps,
  host: HostKind,
  startedAt: Date,
  now = new Date(),
): bigint[] {
  // A release host has no backlog to materialize — returning before the pass
  // also keeps the shared sleep state, which lives outside any host scope,
  // untouched by the materialisation below.
  if (hostExecutionProfile(host).intake !== 'bucket') {
    return [];
  }
  return deps.store.transaction(() =>
    materializeCatchUpBuckets(deps, selectCatchUpMessages(deps, host, startedAt, true), startedAt, now),
  );
}

/**
 * Messages stored in the caller host's conversations after `startedAt`, newest
 * first per Conversation and bounded by the configured history size. The host
 * is selected by its `intake: 'bucket'` trait, so a `release` host has no
 * backlog for this pass to sweep. `unbucketedOnly` keeps a runtime pass from
 * re-materialising messages a later redelivery (or an earlier pass) already
 * put in a bucket.
 */
export function selectCatchUpMessages(
  deps: InvocationQueueDeps,
  host: HostKind,
  startedAt: Date,
  unbucketedOnly: boolean,
): CatchUpMessageRow[] {
  const config = deps.configStore.current().config;
  const scope = hostsWhere((profile) => profile.kind === host && profile.intake === 'bucket');
  const stickerTrigger = hostIntakeSettings(config, host).sticker_trigger_enabled === true ? 1n : 0n;
  const unbucketed = unbucketedOnly
    ? sql`AND NOT EXISTS (SELECT 1 FROM bucket_messages bm WHERE bm.message_id = m.id)`
    : sql``;
  const sessionMessages = sql`
       SELECT m.id, m.conversation_id, m.chat_id, c.host_chat_id AS telegram_chat_id, c.host_kind, c.type AS chat_type,
              m.message_no AS telegram_message_id, m.sent_at AS telegram_date,
              -- Only the original new message can be an ask trigger; edits keep
              -- their normal revisions but must not turn history into a wakeup.
              (SELECT original.raw_fragment_json FROM message_revisions original
               WHERE original.message_id = m.id AND original.revision_no = 1) AS raw_fragment_json,
              CASE WHEN r.kind <> 'service' AND COALESCE(s.is_bot, 0) = 0
                        AND (r.kind <> 'sticker' OR r.text IS NOT NULL OR r.caption IS NOT NULL
                             OR EXISTS (SELECT 1 FROM media WHERE revision_id = r.id AND kind <> 'sticker')
                             OR ${stickerTrigger} = 1) THEN 1 ELSE 0 END AS eligible_human
       FROM messages m
       JOIN message_revisions r ON r.id = m.current_revision_id
       LEFT JOIN senders s ON s.id = r.sender_id
       JOIN chats c ON c.id = m.chat_id
       WHERE m.received_at >= ${startedAt.toISOString()} AND m.visible = 1 AND m.sent_by_bot = 0
         -- Only bucket-intake hosts have a backlog: a room's inputs are
         -- released explicitly, never swept up by a startup or runtime pass.
         AND ${hostKindsSql('c.host_kind', scope)}
         ${unbucketed}
     `;
  const selected = deps.store.orm.all<CatchUpMessageRow>(
    sql`WITH session_messages AS (${sessionMessages}),
     ranked AS (
       SELECT *, ROW_NUMBER() OVER (
         PARTITION BY conversation_id ORDER BY telegram_date DESC, telegram_message_id DESC
       ) AS message_rank
       FROM session_messages
       WHERE conversation_id IN (SELECT conversation_id FROM session_messages WHERE eligible_human = 1)
     )
     SELECT id, conversation_id, chat_id, telegram_chat_id, host_kind, chat_type, telegram_message_id, telegram_date, raw_fragment_json, eligible_human
     FROM ranked
     WHERE message_rank <= ${BigInt(config.agent.history_messages)}
     ORDER BY conversation_id, telegram_date, telegram_message_id`,
  );
  const conversations = new Map(selected.map((message) => [message.conversation_id, message]));
  const selectedIds = new Set(selected.map((message) => message.id));
  for (const message of conversations.values()) {
    const rule = deps.participation.ruleFor(
      deps.store.orm,
      { hostKind: parseHostKind(message.host_kind), hostChatId: message.telegram_chat_id },
      message.chat_type,
    );
    if (rule === undefined || rule.explicitTrigger === null) {
      continue;
    }
    for (const trigger of selectCatchUpTriggers(
      deps,
      sessionMessages,
      message.conversation_id,
      config.agent.history_messages,
      rule.explicitTrigger,
    )) {
      if (!selectedIds.has(trigger.id)) {
        selected.push(trigger);
      }
    }
  }
  return selected.sort((left, right) => {
    if (left.conversation_id !== right.conversation_id) {
      return left.conversation_id < right.conversation_id ? -1 : 1;
    }
    return (
      left.telegram_date.localeCompare(right.telegram_date) ||
      (left.telegram_message_id < right.telegram_message_id ? -1 : 1)
    );
  });
}

/**
 * Scan bounded pages so ordinary traffic cannot evict an explicit trigger or
 * require loading the whole backlog.
 */
function selectCatchUpTriggers(
  deps: InvocationQueueDeps,
  source: SQL,
  conversationId: bigint,
  limit: number,
  trigger: ExplicitTrigger,
): CatchUpMessageRow[] {
  const asks: CatchUpMessageRow[] = [];
  const pageSize = Math.min(limit, 100);
  let before: CatchUpMessageRow | undefined;
  while (asks.length < limit) {
    const cursor: SQL =
      before === undefined
        ? sql``
        : sql`AND (telegram_date < ${before.telegram_date}
      OR (telegram_date = ${before.telegram_date} AND telegram_message_id < ${before.telegram_message_id}))`;
    const page = deps.store.orm.all<CatchUpMessageRow>(sql`WITH session_messages AS (${source})
      SELECT * FROM session_messages WHERE conversation_id = ${conversationId} AND eligible_human = 1
      ${cursor} ORDER BY telegram_date DESC, telegram_message_id DESC LIMIT ${BigInt(pageSize)}`);
    for (const message of page) {
      if (isOriginalExplicitTrigger(deps.bot, trigger, message)) {
        asks.push(message);
      }
      if (asks.length === limit) {
        break;
      }
    }
    if (page.length < pageSize) {
      break;
    }
    before = page.at(-1);
  }
  return asks;
}

/**
 * Whether the row's original revision was the explicit trigger the chat's rule
 * names. An `/ask` is read through the host's narrow ask cue, so the backlog
 * scan never extracts the other cues; an @mention needs the full cue read,
 * through the same `matchTriggerKind` the live gate uses. Without a bot
 * identity nothing can ask or mention it.
 */
function isOriginalExplicitTrigger(
  bot: PerHost<BotIdentity> | undefined,
  trigger: ExplicitTrigger,
  message: CatchUpMessageRow,
): boolean {
  const host = parseHostKind(message.host_kind);
  const identity = bot === undefined ? { id: 0n, username: null } : forHost(bot, host);
  const reader = rawFragmentReader(host);
  return trigger === 'ask'
    ? reader.asks(message.raw_fragment_json, identity)
    : matchTriggerKind(reader.cues(message.raw_fragment_json, identity), []) === trigger;
}

/** Turns selected messages into one catch-up bucket per Conversation. */
export function materializeCatchUpBuckets(
  deps: InvocationQueueDeps,
  selected: readonly CatchUpMessageRow[],
  startedAt: Date,
  now: Date,
): bigint[] {
  const store = deps.store;
  const configStore = deps.configStore;
  const sleepUntil = sleepUntilFor(deps, now);
  // One catch-up bucket per Conversation: forum topics are separate sessions
  // with their own participation state, and the bucket snapshot does not
  // filter its messages by conversation.
  const grouped = new Map<string, CatchUpMessageRow[]>();
  for (const message of selected) {
    const key = message.conversation_id.toString();
    const messages = grouped.get(key);
    if (messages === undefined) {
      grouped.set(key, [message]);
    } else {
      messages.push(message);
    }
  }
  const timestamp = now.toISOString();
  const invocationIds: bigint[] = [];
  for (const messages of grouped.values()) {
    const latest = messages.at(-1);
    if (latest === undefined) {
      continue;
    }
    const rule = deps.participation.ruleFor(
      store.orm,
      { hostKind: parseHostKind(latest.host_kind), hostChatId: latest.telegram_chat_id },
      latest.chat_type,
    );
    const explicitTrigger = rule?.explicitTrigger ?? null;
    const batchMessages =
      explicitTrigger === null
        ? messages
        : messages.filter(
            (message) => message.eligible_human === 1n && isOriginalExplicitTrigger(deps.bot, explicitTrigger, message),
          );
    const catchUpChat = resolveChatConfig(configStore.current().config, store.orm, {
      hostKind: parseHostKind(latest.host_kind),
      hostChatId: latest.telegram_chat_id,
    });
    let skipReason =
      catchUpChat === undefined
        ? 'chat_removed'
        : completeAgentSettings(resolveAgentSettings(configStore.current().config, catchUpChat)) === undefined
          ? 'agent_unconfigured'
          : isChatPaused(store.orm, latest.chat_id)
            ? 'chat_paused'
            : sleepUntil !== null
              ? 'sleeping'
              : (explicitTrigger === null ? participationBlocks(deps, latest, now) : batchMessages.length === 0)
                ? 'participation_gated'
                : undefined;
    const created =
      skipReason === undefined
        ? store.orm
            .insert(buckets)
            .values({
              conversationId: latest.conversation_id,
              state: 'queued',
              kind: 'startup_catch_up',
              // Recovery ages queued work from this clock. A slow/resumed
              // drain is fresh work, not an expired bucket; message selection
              // still uses the persisted drain start.
              firstReceivedAt: timestamp,
              deadlineAt: timestamp,
              queuedAt: timestamp,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .returning({ id: buckets.id })
            .get()
        : store.orm
            .insert(buckets)
            .values({
              conversationId: latest.conversation_id,
              state: 'skipped_budget',
              kind: 'startup_catch_up',
              firstReceivedAt: startedAt.toISOString(),
              deadlineAt: timestamp,
              finishedAt: timestamp,
              errorCode: skipReason,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .returning({ id: buckets.id })
            .get();
    if (created === undefined) {
      throw new Error('buckets insert returned no row');
    }
    const bucketId = created.id;
    if (skipReason === 'sleeping' && sleepUntil !== null) {
      logSleepingSkip(latest.telegram_chat_id, bucketId, null, sleepUntil);
    }
    const auditMessages = skipReason === undefined ? batchMessages : messages;
    for (const [sequence, message] of auditMessages.entries()) {
      store.orm
        .insert(bucketMessages)
        .values({ bucketId, messageId: message.id, sequenceNo: BigInt(sequence + 1), sourceBucketId: bucketId })
        .run();
    }
    if (skipReason === undefined && catchUpChat !== undefined) {
      if (
        proactiveAllows(
          deps,
          bucketId,
          latest.chat_id,
          parseHostKind(latest.host_kind),
          latest.telegram_chat_id,
          latest.chat_type,
          latest.conversation_id,
          catchUpChat,
          now,
        )
      ) {
        invocationIds.push(
          enqueueBucketInvocation(
            deps,
            bucketId,
            latest.conversation_id,
            parseHostKind(latest.host_kind),
            now,
            explicitTrigger !== null,
          ),
        );
      } else {
        skipReason = 'proactive_reply_skipped';
        markBucketSkipped(deps, bucketId, now, skipReason);
      }
    }
  }
  return invocationIds;
}

// A chat outside its active periods only receives a catch-up bucket when a
// mention, reply, or keyword hit already refreshed its attention window.
function participationBlocks(deps: InvocationQueueDeps, message: CatchUpMessageRow, now: Date): boolean {
  const rule = deps.participation.ruleFor(
    deps.store.orm,
    { hostKind: parseHostKind(message.host_kind), hostChatId: message.telegram_chat_id },
    message.chat_type,
  );
  return rule !== undefined && !isConversationActive(deps.store.orm, rule, message.conversation_id, now);
}
