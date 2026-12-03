import { afterAll, describe, expect, test } from 'vitest';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import type { Update } from 'grammy/types';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import type { InvocationOutcome } from '../../src/orchestration/scheduler/index.ts';
import { sleep } from '../helpers.ts';
import {
  cleanupFixtureDirectories,
  fauxAgent,
  fixture,
  type Fixture,
  update,
  withoutIdleWait,
} from '../context/hot-inject-fixtures.ts';

afterAll(cleanupFixtureDirectories);

type Response = Parameters<ReturnType<typeof fauxAgent>['setResponses']>[0][number];

interface Step {
  /** A Telegram update delivered while the model is still working on this response. */
  readonly during?: Update;
  readonly reply: Parameters<typeof fauxAssistantMessage>[0];
}

/**
 * Drives invocations through the real scheduler until `runs` of them have
 * finished. Every model request is recorded, so a test can tell which
 * invocation saw which batch.
 */
async function drive(
  fixtureSetup: Fixture,
  steps: readonly Step[],
  runs: number,
): Promise<{ readonly requests: string[]; readonly started: bigint[]; readonly outcomes: InvocationOutcome[] }> {
  const faux = fauxAgent();
  const requests: string[] = [];
  let scheduler!: BucketScheduler;
  faux.setResponses(
    steps.map(
      (step): Response =>
        (context) => {
          requests.push(JSON.stringify(context.messages));
          if (step.during !== undefined) {
            fixtureSetup.ingestion.ingest(step.during, new Date());
            scheduler.wake();
          }
          const toolUse =
            Array.isArray(step.reply) || (typeof step.reply === 'object' && step.reply.type === 'toolCall');
          return fauxAssistantMessage(step.reply, toolUse ? { stopReason: 'toolUse' } : {});
        },
    ),
  );
  const runtime = await fixtureSetup.runtimeWith(faux);
  const started: bigint[] = [];
  const outcomes: InvocationOutcome[] = [];
  let finished!: () => void;
  const allFinished = new Promise<void>((resolve) => {
    finished = resolve;
  });
  scheduler = new BucketScheduler(
    fixtureSetup.store,
    fixtureSetup.configStore,
    async (invocationId, snapshot, signal) => {
      started.push(invocationId);
      const outcome = await runtime.run(invocationId, snapshot, signal);
      outcomes.push(outcome);
      if (outcomes.length === runs) {
        finished();
      }
      return outcome;
    },
    fixtureSetup.conversationRuntime,
  );
  try {
    scheduler.start();
    fixtureSetup.ingestion.ingest(update(1, 10, 'hello'), new Date());
    scheduler.wake();
    await allFinished;
    // Let the scheduler's terminal-state transaction land before asserting.
    await sleep(50);
  } finally {
    await scheduler.stop();
  }
  return { requests, started, outcomes };
}

function toolNamesOfModelCalls(fixtureSetup: Fixture, invocationId: bigint): string[][] {
  return fixtureSetup.store.db
    .prepare<[bigint], { tools_json: string }>('SELECT tools_json FROM model_calls WHERE invocation_id = ? ORDER BY id')
    .all(invocationId)
    .map((row) => JSON.parse(row.tools_json) as string[]);
}

describe('end_invocation', () => {
  test('stays hidden from the model unless the harness turns it on', async () => {
    const fixtureSetup = await fixture(withoutIdleWait);
    try {
      expect(fixtureSetup.config.agent.end_invocation_enabled).toBeUndefined();
      const { started, outcomes } = await drive(fixtureSetup, [{ reply: '' }], 1);
      const invocationId = started[0] ?? 0n;
      expect(outcomes).toEqual([{ state: 'completed', reason: 'completed' }]);
      const calls = toolNamesOfModelCalls(fixtureSetup, invocationId);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain('send');
      expect(calls[0]).not.toContain('end_invocation');
      const registry = fixtureSetup.store.db
        .prepare<[bigint], { tool_registry_json: string }>('SELECT tool_registry_json FROM invocations WHERE id = ?')
        .get(invocationId)?.tool_registry_json;
      expect(registry).not.toContain('end_invocation');
    } finally {
      fixtureSetup.store.close();
    }
  });

  test('closes the run after the turn, so a batch that arrives meanwhile opens a new invocation', async () => {
    // The idle grace (2 s in this fixture) would otherwise keep the run open and
    // hand it the follow-up batch: ending the invocation is what sends that
    // batch back through the scheduler as a fresh invocation.
    const fixtureSetup = await fixture((config) => {
      config.agent!.end_invocation_enabled = true;
    });
    const { store } = fixtureSetup;
    try {
      const { requests, started, outcomes } = await drive(
        fixtureSetup,
        [
          {
            during: update(2, 11, 'second message'),
            reply: [
              fauxToolCall('send', { kind: 'text', text: 'okay, going quiet' }, { id: 'call-send' }),
              fauxToolCall('end_invocation', {}, { id: 'call-end' }),
            ],
          },
          // The follow-up's own invocation ends the same way, without a reply.
          { reply: fauxToolCall('end_invocation', {}, { id: 'call-end-2' }) },
        ],
        2,
      );
      const [first, second] = started;
      if (first === undefined || second === undefined) {
        throw new Error('Expected two invocations');
      }
      expect(outcomes).toEqual([
        { state: 'completed', reason: 'end_invocation' },
        { state: 'completed', reason: 'end_invocation' },
      ]);

      // The first run stopped after the turn that ended it: one model call, one
      // turn, and the batch that arrived meanwhile was never attached to it.
      expect(
        store.db
          .prepare<[bigint], { state: string; completion_reason: string | null; turns_used: bigint }>(
            'SELECT state, completion_reason, turns_used FROM invocations WHERE id = ?',
          )
          .get(first),
      ).toEqual({ state: 'completed', completion_reason: 'end_invocation', turns_used: 1n });
      const firstCalls = toolNamesOfModelCalls(fixtureSetup, first);
      expect(firstCalls).toHaveLength(1);
      expect(firstCalls[0]).toEqual(expect.arrayContaining(['send', 'end_invocation']));
      expect(
        store.db
          .prepare<[bigint], { count: bigint }>(
            'SELECT COUNT(*) AS count FROM invocation_buckets WHERE invocation_id = ?',
          )
          .get(first)?.count,
      ).toBe(1n);

      // The send in the same response still went out; the end call is audited
      // as a successful call with no Telegram side effect.
      expect(
        store.db
          .prepare<[bigint], { tool_name: string; state: string; side_effect: bigint }>(
            'SELECT tool_name, state, side_effect FROM tool_calls WHERE invocation_id = ? ORDER BY id',
          )
          .all(first),
      ).toEqual([
        { tool_name: 'send', state: 'success', side_effect: 1n },
        { tool_name: 'end_invocation', state: 'success', side_effect: 0n },
      ]);
      expect(store.db.prepare<[], { count: bigint }>('SELECT COUNT(*) AS count FROM host_sends').get()?.count).toBe(1n);

      // The follow-up opened the second invocation; the Context stays continuous
      // across the two, so the new run reads its own last words and the end call.
      expect(requests).toHaveLength(2);
      expect(requests[0]).not.toContain('second message');
      expect(requests[1]).toContain('second message');
      expect(requests[1]).toContain('okay, going quiet');
      expect(
        store.db
          .prepare<[bigint], { completion_reason: string | null }>(
            'SELECT completion_reason FROM invocations WHERE id = ?',
          )
          .get(second)?.completion_reason,
      ).toBe('end_invocation');

      // The canonical history keeps the ended turn: the tool result of
      // end_invocation is persisted under the first invocation.
      const persisted = store.db
        .prepare<[bigint], { role: string; payload_json: string }>(
          'SELECT role, payload_json FROM context_messages WHERE invocation_id = ? ORDER BY seq',
        )
        .all(first);
      expect(persisted.map((row) => row.role)).toEqual(['user', 'assistant', 'toolResult', 'toolResult']);
      expect(persisted.at(-1)?.payload_json).toContain('"toolName":"end_invocation"');
    } finally {
      store.close();
    }
  });
});
