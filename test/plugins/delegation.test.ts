import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { expect, test } from 'vitest';
import { SecretStore } from '../../src/platform/secrets.ts';
import { loadPlugins } from '../../src/plugins/plugin.ts';
import type { PluginTaskSettlement } from '../../src/plugins/service.ts';
import { checkpointTexts, fixture, receipt, update } from '../tasks/context-fixtures.ts';
import { createWorkerPlugin } from './worker-fixture.ts';

/**
 * The whole delegation path of a background plugin, driven by the real
 * Scheduler and agent runtime: neither knows the plugin exists.
 */
async function workerRuntime() {
  const { plugin, probe } = createWorkerPlugin();
  const plugins = loadPlugins([plugin]);
  const f = await fixture(undefined, plugins);
  const start = () =>
    plugins.services.start({
      store: f.store,
      configStore: f.configStore,
      secrets: new SecretStore(),
      tasks: f.tasks,
      isHostReady: () => true,
      log: () => undefined,
    });
  return { ...f, plugin, probe, plugins, start };
}

test('delegate → progress → result: the agent never waits and hears back through receipts', async () => {
  const f = await workerRuntime();
  await f.start();
  const seen: string[] = [];
  const answer = (text: string) => [
    (context: unknown) => {
      seen.push(JSON.stringify(context));
      return fauxAssistantMessage(fauxToolCall('send', { kind: 'text', text }), { stopReason: 'toolUse' });
    },
    fauxAssistantMessage(''),
  ];
  f.faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall('execute', { action: 'call', tool: 'delegate_work', input: { brief: 'collect sources' } }),
      { stopReason: 'toolUse' },
    ),
    ...answer('on it'),
    ...answer('halfway there'),
    ...answer('all done'),
  ]);
  f.ingestion.ingest(update(1, 'please research this'));
  f.scheduler.start();
  const idle = () =>
    expect
      .poll(() => f.store.db.prepare("SELECT id FROM invocations WHERE state IN ('queued', 'running')").all().length, {
        timeout: 5_000,
      })
      .toBe(0);

  // The invocation that delegated is over while the job is still open.
  await expect.poll(() => f.sends, { timeout: 5_000 }).toEqual(['on it']);
  await idle();
  const [job] = f.probe.jobs;
  expect(job).toMatchObject({ brief: 'collect sources', conversationId: 1n });
  const worker = f.probe.host!.tasks.inConversation(job!.conversationId);
  expect(worker.get(job!.taskId)?.state).toBe('waiting');
  expect(receipt(f.store, job!.taskId)).toBeUndefined();

  // Progress arrives as an event of its own; the task goes on.
  expect(worker.report(job!.taskId, { found: 3 })).toBe(true);
  f.scheduler.wake();
  await expect.poll(() => f.sends, { timeout: 5_000 }).toEqual(['on it', 'halfway there']);
  await idle();
  expect(worker.get(job!.taskId)?.state).toBe('waiting');

  expect(worker.complete(job!.taskId, { summary: 'three sources' })).toBe(true);
  // A repeated event of an unreliable external environment changes nothing.
  expect(worker.complete(job!.taskId, { summary: 'three sources' })).toBe(false);
  f.scheduler.wake();
  await expect.poll(() => f.sends, { timeout: 5_000 }).toEqual(['on it', 'halfway there', 'all done']);
  await idle();
  expect(receipt(f.store, job!.taskId)).toMatchObject({ state: 'handled', invocation_outcome: 'completed' });

  const batches = checkpointTexts(f.store).map((entry) => entry.text);
  const [, progress, completion] = batches;
  expect(batches).toHaveLength(3);
  expect(progress).toContain('reported progress');
  expect(progress).not.toContain('A long-running task has finished');
  expect(parseReceipt(progress!)).toEqual({
    task_id: job!.taskId.toString(),
    plugin_id: 'worker',
    status: 'progress',
    context: { brief: 'collect sources' },
    progress: { found: 3 },
  });
  expect(completion).toContain('A long-running task has finished');
  expect(parseReceipt(completion!)).toMatchObject({
    task_id: job!.taskId.toString(),
    status: 'completed',
    result: { summary: 'three sources' },
  });
  expect(seen).toHaveLength(3);
});

function parseReceipt(text: string): unknown {
  return JSON.parse(text.split('<untrusted_task_receipt>\n')[1]!.split('\n</untrusted_task_receipt>')[0]!);
}

test('a restart hands the interrupted work back to the plugin, which reports the failure', async () => {
  const f = await workerRuntime();
  const { taskId } = f.tasks.scoped('worker', 1n).create({ payload: { brief: 'left behind' } });
  f.tasks.scoped('other', 1n).create({ payload: { brief: 'not mine' } });
  await f.start();
  expect(f.probe.interrupted).toEqual([{ brief: 'left behind' }]);
  expect(receipt(f.store, taskId)).toMatchObject({ state: 'pending' });
  f.faux.setResponses([fauxAssistantMessage('noted')]);
  f.scheduler.start();
  await expect.poll(() => receipt(f.store, taskId)?.state, { timeout: 5_000 }).toBe('handled');
  expect(checkpointTexts(f.store)[0]?.text).toContain('"error":{"code":"interrupted"}');
});

test('a service settles tasks but cannot start an event in a Conversation nobody delegated from', async () => {
  const f = await workerRuntime();
  await f.start();
  const worker: PluginTaskSettlement = f.probe.host!.tasks.inConversation(1n);
  expect(Object.keys(worker).sort()).toEqual(['cancel', 'complete', 'fail', 'get', 'list', 'report']);
  const foreign = f.tasks.scoped('other', 1n).create({ payload: {} });
  expect(worker.complete(foreign.taskId, {})).toBe(false);
  expect(worker.report(foreign.taskId, {})).toBe(false);
  expect(worker.list()).toEqual([]);
});

test('without the plugin the core still delivers what it left and runs on', async () => {
  // The same database after the plugin was deleted: a result it had already
  // reported is delivered, an unsettled task stays inert.
  const f = await fixture(undefined, loadPlugins([]));
  const orphan = f.tasks.scoped('worker', 1n);
  const settled = orphan.create({ payload: { brief: 'finished before removal' } });
  const open = orphan.create({ payload: { brief: 'never finished' } });
  orphan.report(open.taskId, { found: 1 });
  orphan.complete(settled.taskId, { ok: true });
  f.faux.setResponses([
    fauxAssistantMessage('one'),
    fauxAssistantMessage('two'),
    fauxAssistantMessage(fauxToolCall('send', { kind: 'text', text: 'hello' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(''),
  ]);
  f.scheduler.start();
  await expect.poll(() => receipt(f.store, settled.taskId)?.state, { timeout: 5_000 }).toBe('handled');
  await expect
    .poll(() => f.store.db.prepare("SELECT task_id FROM task_receipts WHERE state <> 'handled'").all(), {
      timeout: 5_000,
    })
    .toEqual([]);
  f.ingestion.ingest(update(1, 'hi'));
  f.scheduler.wake();
  await expect.poll(() => f.sends, { timeout: 5_000 }).toEqual(['hello']);
});
