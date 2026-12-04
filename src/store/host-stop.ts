/**
 * Database side of stopping one host's connection instance.
 *
 * Stopping a connection is not a transport detail: work already accepted for
 * that host's conversations must not survive it, or a queued reply from a
 * revoked or replaced bot would be sent by its successor. Queued and collecting
 * batches expire, queued invocations abort, and any long-task receipt whose
 * delivery provably never started returns to `pending` so it happens once the
 * instance is back. Only the named host's conversations are touched; every
 * other host keeps its queue exactly as it is.
 *
 * The reason code is the caller's: each host writes its own, so the audit shows
 * which connection ended the work.
 */

import { sql } from 'drizzle-orm';
import type { HostKind } from '../platform/im-host/identity.ts';
import { hostKindsSql } from './host-scope.ts';
import { asRunResult, type BusinessStore } from './store.ts';

export interface AbandonedHostWork {
  readonly expiredBuckets: number;
  readonly abortedInvocations: number;
  /** Invocations still running when the work was abandoned; the caller aborts them. */
  readonly runningInvocationIds: readonly bigint[];
}

/**
 * One transaction that closes everything `host` has not started, so an
 * instance stop cannot leave a fresh invocation behind.
 *
 * A batch attached to a running invocation but not yet injected would be
 * re-queued when that run releases it; expiring it first makes the release a
 * no-op, and the receipt reset below is what returns its delivery to `pending`.
 * Receipts of queued invocations are reset before their invocations abort,
 * because `claimed` is the link between them.
 */
export function abandonHostWork(
  store: BusinessStore,
  host: HostKind,
  reason: string,
  now = new Date(),
): AbandonedHostWork {
  const timestamp = now.toISOString();
  const conversations = sql`(
    SELECT v.id FROM conversations v JOIN chats c ON c.id = v.chat_id WHERE ${hostKindsSql('c.host_kind', [host])}
  )`;
  return store.transaction(() => {
    const running = store.orm
      .all<{ id: bigint }>(
        sql`SELECT i.id FROM invocations i
          JOIN conversations v ON v.id = i.conversation_id
          JOIN chats c ON c.id = v.chat_id
          WHERE i.state = 'running' AND ${hostKindsSql('c.host_kind', [host])}
          ORDER BY i.id`,
      )
      .map((row) => row.id);

    const expiredBuckets = asRunResult(
      store.orm.run(sql`UPDATE buckets
        SET state = 'expired', error_code = ${reason},
            finished_at = ${timestamp}, updated_at = ${timestamp}
        WHERE conversation_id IN ${conversations}
          AND (
            state IN ('collecting', 'queued')
            OR (
              state = 'running' AND id IN (
                SELECT ib.bucket_id FROM invocation_buckets ib
                JOIN invocations i ON i.id = ib.invocation_id
                WHERE i.state = 'running' AND ib.injected_at IS NULL AND ib.bucket_id <> i.bucket_id
              )
            )
          )`),
    ).changes;

    // The delivery itself was never attempted, so the receipt goes back to the
    // queue instead of being cancelled like an admin stop would cancel it.
    store.orm.run(sql`UPDATE task_receipts
      SET state = 'pending', invocation_id = NULL, bucket_id = NULL, claimed_at = NULL,
          handled_at = NULL, invocation_outcome = NULL, completion_reason = NULL,
          cancelled_at = NULL, cancelled_by = NULL, admin_cancelled = 0, cancel_reason = NULL,
          updated_at = ${timestamp}
      WHERE state = 'claimed' AND invocation_id IN (
        SELECT i.id FROM invocations i
        JOIN conversations v ON v.id = i.conversation_id JOIN chats c ON c.id = v.chat_id
        WHERE i.state = 'queued' AND ${hostKindsSql('c.host_kind', [host])}
      )`);

    const abortedInvocations = asRunResult(
      store.orm.run(sql`UPDATE invocations
        SET state = 'aborted', completion_reason = ${reason}, finished_at = ${timestamp}
        WHERE state = 'queued' AND conversation_id IN ${conversations}`),
    ).changes;

    return { expiredBuckets, abortedInvocations, runningInvocationIds: running };
  });
}

/**
 * Waits until the aborted runs have persisted their own terminal state. The
 * budget is a courtesy to the restart path, not a correctness requirement:
 * whatever is still running is reported and the caller carries on.
 */
export async function waitForInvocations(
  store: BusinessStore,
  ids: readonly bigint[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
  pollIntervalMs = 25,
): Promise<readonly bigint[]> {
  if (ids.length === 0) {
    return [];
  }
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const remaining = (): readonly bigint[] =>
    store.orm
      .all<{ id: bigint }>(sql`SELECT id FROM invocations WHERE state = 'running' AND id IN (${list}) ORDER BY id`)
      .map((row) => row.id);
  const deadline = Date.now() + timeoutMs;
  while (!signal?.aborted && Date.now() < deadline) {
    const running = remaining();
    if (running.length === 0) {
      return [];
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  return remaining();
}

/**
 * Returns receipts of interrupted invocations to `pending` when their delivery
 * provably did not happen, and marks the batches those runs opened with the
 * stop reason.
 *
 * A claim is never replayed once its outcome may be known to the platform: a
 * run that finished on its own before the abort landed, one that already
 * started a send, and one still running after the grace period all keep their
 * receipts. Only two shapes are safe to deliver again — a batch the stop
 * expired before the run injected it (`suppressed` with the stop reason), and
 * a run that ended `aborted` without ever starting a side effect.
 */
export function restoreAbandonedReceipts(
  store: BusinessStore,
  ids: readonly bigint[],
  reason: string,
  now = new Date(),
): void {
  if (ids.length === 0) {
    return;
  }
  const timestamp = now.toISOString();
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  store.transaction(() => {
    store.orm.run(sql`UPDATE task_receipts
      SET state = 'pending', invocation_id = NULL, bucket_id = NULL, claimed_at = NULL,
          handled_at = NULL, invocation_outcome = NULL, completion_reason = NULL,
          cancelled_at = NULL, cancelled_by = NULL, admin_cancelled = 0, cancel_reason = NULL,
          updated_at = ${timestamp}
      WHERE invocation_id IN (${list})
        AND (
          (state = 'suppressed' AND cancel_reason = ${reason})
          OR (
            state IN ('claimed', 'handled') AND invocation_id IN (
              SELECT id FROM invocations
              WHERE id IN (${list}) AND state = 'aborted' AND side_effect_started = 0
            )
          )
        )`);
    // The abort itself closes the opening batch without a reason; the stop is
    // what ended it, so record that instead of leaving the cause empty.
    store.orm.run(sql`UPDATE buckets
      SET error_code = ${reason}, updated_at = ${timestamp}
      WHERE error_code IS NULL AND state IN ('aborted', 'expired')
        AND id IN (
          SELECT bucket_id FROM invocations WHERE id IN (${list})
          UNION
          SELECT bucket_id FROM invocation_buckets WHERE invocation_id IN (${list})
        )`);
  });
}
