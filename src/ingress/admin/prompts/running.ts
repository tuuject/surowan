import { eq, sql } from 'drizzle-orm';
import type { BucketScheduler } from '../../../orchestration/scheduler/index.ts';
import { asRunResult, type Orm } from '../../../store/store.ts';
import type { PromptScope } from '../../../store/prompt-versions.ts';
import { chatMigrations } from '../../../store/schema/index.ts';

export interface AffectedInvocation {
  readonly id: bigint;
  readonly conversationId: bigint;
}

/**
 * Running invocations still under a prompt older than the active one: their
 * `config_hash` is the snapshot they started with, so any hash difference means
 * a prompt they did not start with is now active. Queued invocations take the
 * new prompt when they start and are never affected.
 */
export function affectedRunningInvocations(
  orm: Orm,
  activeHash: string,
  scope: PromptScope,
  configuredChatId: bigint | undefined,
): AffectedInvocation[] {
  let telegramIds: bigint[] | undefined;
  if (scope === 'group') {
    if (configuredChatId === undefined) {
      return [];
    }
    telegramIds = groupTelegramIds(orm, configuredChatId);
    if (telegramIds.length === 0) {
      return [];
    }
  }
  return orm.all<AffectedInvocation>(sql`SELECT i.id AS id, i.conversation_id AS conversation_id
    FROM invocations i
    JOIN conversations v ON v.id = i.conversation_id
    WHERE i.state = 'running' AND i.config_hash <> ${activeHash}${
      telegramIds === undefined
        ? sql``
        : sql` AND v.chat_id IN (SELECT c.id FROM chats c WHERE c.host_kind = 'telegram' AND c.host_chat_id IN (${sql.join(
            telegramIds.map((id) => sql`${id}`),
            sql`, `,
          )}))`
    }`);
}

/**
 * Telegram chat IDs whose conversations run under this configured Chat: the
 * configured ID plus the group-migration target, so pre-migration
 * conversations are covered too.
 */
function groupTelegramIds(orm: Orm, configuredChatId: bigint): bigint[] {
  const ids = [configuredChatId];
  const migration = orm
    .select({ newChatId: chatMigrations.newChatId })
    .from(chatMigrations)
    .where(eq(chatMigrations.oldChatId, configuredChatId))
    .get();
  if (migration !== undefined && !ids.includes(migration.newChatId)) {
    ids.push(migration.newChatId);
  }
  return ids;
}

export interface CancelPromptRunningResult {
  readonly expired_buckets: number;
  readonly canceled_invocations: number;
}

/**
 * Cancels only the running invocations affected by a prompt change, unlike the
 * global cancel: collecting and queued buckets stay untouched — they are future
 * invocations and start under the new prompt. Already-sent messages and
 * completed effects are not undone.
 */
export function cancelPromptRunningInvocations(
  orm: Orm,
  scheduler: BucketScheduler | undefined,
  activeHash: string,
  scope: PromptScope,
  configuredChatId: bigint | undefined,
  now = new Date(),
): CancelPromptRunningResult {
  const affected = affectedRunningInvocations(orm, activeHash, scope, configuredChatId);
  if (affected.length === 0) {
    return { expired_buckets: 0, canceled_invocations: 0 };
  }
  const ids = sql.join(
    affected.map((row) => sql`${row.id}`),
    sql`, `,
  );
  const timestamp = now.toISOString();
  // Close the database side first: the aborted runs release their un-injected
  // batches when they stop, and those must already be expired by then.
  const buckets = asRunResult(
    orm.run(sql`UPDATE buckets
     SET state = 'expired', error_code = 'admin_cancel', finished_at = ${timestamp}, updated_at = ${timestamp}
     WHERE state IN ('collecting', 'queued', 'running') AND id IN (
       SELECT ib.bucket_id FROM invocation_buckets ib
       JOIN invocations i ON i.id = ib.invocation_id
       WHERE i.id IN (${ids}) AND ib.injected_at IS NULL AND ib.bucket_id <> i.bucket_id
     )`),
  );
  const canceled = scheduler?.abortInvocations(affected.map((row) => row.id)) ?? 0;
  scheduler?.wake();
  return { expired_buckets: buckets.changes, canceled_invocations: canceled };
}
