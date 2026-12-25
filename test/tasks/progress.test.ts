import { afterEach, describe, expect, test } from 'vitest';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import type { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { cleanupTestDirectories, ctx, initDb, seedInvocation } from './fixtures.ts';

afterEach(cleanupTestDirectories);

interface ReceiptRow {
  readonly task_id: bigint;
  readonly parent_task_id: bigint | null;
  readonly state: string;
  readonly result_json: string | null;
  readonly cancel_reason: string | null;
}

function receipts(store: SqliteStore): ReceiptRow[] {
  return store.db
    .prepare<[], ReceiptRow>(
      `SELECT r.task_id, t.parent_task_id, r.state, r.result_json, r.cancel_reason
         FROM task_receipts r JOIN long_tasks t ON t.id = r.task_id ORDER BY r.task_id`,
    )
    .all();
}

async function delegated() {
  const { store, conversationId } = await initDb();
  seedInvocation(store, 100n, conversationId);
  let wakes = 0;
  const tasks = new LongTaskService(store.orm, () => {
    wakes += 1;
  });
  const invocation = tasks.invocationScope('worker', ctx(conversationId), ['telegram']);
  const { taskId } = invocation.create({
    payload: { brief: 'collect sources' },
    delivery: { bypassDailyBudget: true, mentionUser: { userId: 42n, displayName: 'Alice' } },
  });
  return {
    store,
    tasks,
    taskId,
    conversationId,
    invocation,
    worker: tasks.scoped('worker', conversationId),
    wakes: () => wakes,
  };
}

describe('task progress', () => {
  test('a report is its own pending receipt and leaves the task waiting', async () => {
    const { store, taskId, worker, wakes } = await delegated();
    const before = wakes();
    expect(worker.report(taskId, { step: 1 })).toBe(true);
    expect(wakes()).toBe(before + 1);
    expect(worker.get(taskId)?.state).toBe('waiting');
    expect(receipts(store)).toEqual([
      expect.objectContaining({ parent_task_id: taskId, state: 'pending', result_json: '{"step":1}' }),
    ]);
    // Neither the mention nor the budget bypass of the final result applies to a report.
    expect(
      store.db
        .prepare('SELECT delivery_json, created_by_invocation_id FROM long_tasks WHERE parent_task_id = ?')
        .get(taskId),
    ).toEqual({ delivery_json: '{"bypassDailyBudget":false}', created_by_invocation_id: null });
  });

  test('a newer report replaces one nobody picked up, and only that one', async () => {
    const { store, taskId, worker } = await delegated();
    worker.report(taskId, { step: 1 });
    worker.report(taskId, { step: 2 });
    expect(receipts(store).map((row) => row.result_json)).toEqual(['{"step":2}']);
    store.db.prepare("UPDATE task_receipts SET state = 'handled'").run();
    worker.report(taskId, { step: 3 });
    expect(receipts(store).map((row) => [row.state, row.result_json])).toEqual([
      ['handled', '{"step":2}'],
      ['pending', '{"step":3}'],
    ]);
  });

  test('settling drops the undelivered report and later reports are refused', async () => {
    const { store, taskId, worker } = await delegated();
    worker.report(taskId, { step: 1 });
    expect(worker.complete(taskId, { ok: true })).toBe(true);
    expect(receipts(store)).toEqual([
      expect.objectContaining({ task_id: taskId, state: 'pending', result_json: '{"ok":true}' }),
      expect.objectContaining({ parent_task_id: taskId, state: 'suppressed', cancel_reason: 'task_settled' }),
    ]);
    expect(worker.report(taskId, { step: 2 })).toBe(false);
    expect(worker.complete(taskId, { ok: 'again' })).toBe(false);
  });

  test('a cancelled task silences its report, and the worker learns it from the next one', async () => {
    const { store, taskId, worker, invocation } = await delegated();
    worker.report(taskId, { step: 1 });
    expect(invocation.cancel(taskId)).toBe(true);
    expect(receipts(store).map((row) => row.state)).toEqual(['suppressed', 'suppressed']);
    expect(worker.report(taskId, { step: 2 })).toBe(false);
  });

  test('removing the Chat cancels the task together with its report', async () => {
    const { store, tasks, taskId, worker, conversationId } = await delegated();
    worker.report(taskId, { step: 1 });
    tasks.cancelForConversations([conversationId]);
    expect(receipts(store).map((row) => row.state)).toEqual(['suppressed', 'suppressed']);
  });

  test('a report never shows up as a task of its own', async () => {
    const { store, tasks, taskId, worker, invocation, conversationId } = await delegated();
    worker.report(taskId, { step: 1 });
    const child = receipts(store)[0]!.task_id;
    expect(invocation.list().map((task) => task.id)).toEqual([taskId]);
    expect(worker.list().map((task) => task.id)).toEqual([taskId]);
    expect(worker.get(child)).toBeUndefined();
    expect(tasks.waiting('worker')).toEqual([
      expect.objectContaining({ id: taskId, conversationId, payload: { brief: 'collect sources' } }),
    ]);
    // The quota of the creating invocation counts delegations, not their reports.
    expect(tasks.atInvocationQuota('worker', 100n, { max: 2, counts: 'created' })).toBe(false);
  });

  test('another plugin or Conversation cannot report on the task', async () => {
    const { store, tasks, taskId, conversationId } = await delegated();
    expect(tasks.scoped('other', conversationId).report(taskId, {})).toBe(false);
    expect(tasks.scoped('worker', 201n).report(taskId, {})).toBe(false);
    expect(tasks.waiting('other')).toEqual([]);
    expect(receipts(store)).toEqual([]);
  });

  test('deleting the task deletes its reports', async () => {
    const { store, taskId, worker } = await delegated();
    worker.report(taskId, { step: 1 });
    store.db.prepare('DELETE FROM long_tasks WHERE id = ?').run(taskId);
    expect(receipts(store)).toEqual([]);
    expect(store.db.prepare('SELECT id FROM long_tasks').all()).toEqual([]);
  });
});
