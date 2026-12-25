import { and, eq, inArray } from 'drizzle-orm';
import { longTasks, taskReceipts } from '../schema/index.ts';
import type { Orm } from '../store.ts';
import { deliveryText } from './delivery.ts';
import { jsonText, MAX_JSON } from './json.ts';

/**
 * Progress of a task that is still waiting. A report is a child row that is
 * already settled and carries its own pending receipt, so the Scheduler claims,
 * injects and recovers it exactly like a completion and knows nothing about
 * progress. The child copies the parent's payload, never its delivery policy: a
 * report neither mentions anyone nor bypasses the daily budget.
 */

/**
 * Records one report; false when the task is no longer waiting, which is how a
 * worker learns that it was cancelled. A report nobody has picked up yet is
 * overwritten instead of queued behind, so a fast reporter costs at most one
 * undelivered receipt per task.
 */
export function reportProgress(
  orm: Orm,
  pluginId: string,
  conversationId: bigint,
  taskId: bigint,
  progress: unknown,
  now = new Date(),
): boolean {
  const resultJson = jsonText(progress, MAX_JSON, 'progress');
  const at = now.toISOString();
  return orm.transaction(
    () => {
      const parent = orm
        .select({ payloadJson: longTasks.payloadJson })
        .from(longTasks)
        .where(
          and(
            eq(longTasks.id, taskId),
            eq(longTasks.pluginId, pluginId),
            eq(longTasks.conversationId, conversationId),
            eq(longTasks.state, 'waiting'),
          ),
        )
        .get();
      if (parent === undefined) {
        return false;
      }
      const replaced = orm
        .update(taskReceipts)
        .set({ resultJson, updatedAt: at })
        .where(pendingReports(orm, taskId))
        .run();
      if (replaced.changes > 0) {
        return true;
      }
      const child = orm
        .insert(longTasks)
        .values({
          pluginId,
          conversationId,
          parentTaskId: taskId,
          payloadJson: parent.payloadJson,
          state: 'completed',
          deliveryJson: deliveryText(undefined),
          createdAt: at,
          updatedAt: at,
          finishedAt: at,
        })
        .returning({ id: longTasks.id })
        .get();
      if (child === undefined) {
        throw new Error('Progress report returned no row');
      }
      orm
        .insert(taskReceipts)
        .values({ taskId: child.id, status: 'completed', resultJson, state: 'pending', createdAt: at, updatedAt: at })
        .run();
      return true;
    },
    { behavior: 'immediate' },
  );
}

/**
 * Drops the undelivered report of a task that just settled: the final result
 * says more, and a cancelled task has nothing left to say. Runs inside the
 * settling transaction.
 */
export function suppressPendingProgress(orm: Orm, taskId: bigint, at: string): void {
  orm
    .update(taskReceipts)
    .set({ state: 'suppressed', updatedAt: at, cancelledAt: at, cancelReason: 'task_settled' })
    .where(pendingReports(orm, taskId))
    .run();
}

function pendingReports(orm: Orm, taskId: bigint) {
  return and(
    eq(taskReceipts.state, 'pending'),
    inArray(
      taskReceipts.taskId,
      orm.select({ id: longTasks.id }).from(longTasks).where(eq(longTasks.parentTaskId, taskId)),
    ),
  );
}
