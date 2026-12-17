/**
 * Free calls (cost = 0 with reported tokens) enter the permanent ledger once
 * across every writer; zero-token free calls, negative costs and missing costs
 * stay out.
 */
import { afterAll, expect, test } from 'vitest';
import { listCosts } from '../../src/ingress/admin/audit/costs.ts';
import { insertPendingDecision, settleDecision } from '../../src/orchestration/decision-gate/record.ts';
import {
  captureReplaySubject,
  recordImageAttemptCharge,
  recordModelCallCharge,
  recordReplayCharge,
} from '../../src/store/cost-ledger.ts';
import { seedAdminFixture } from '../fixtures/admin-seed.ts';
import { T } from '../fixtures/admin-seed-data.ts';
import { cleanupSchemaDirectories, openStore } from '../schema/fixtures.ts';

afterAll(cleanupSchemaDirectories);

test('free calls with tokens enter the ledger once; zero-token, negative and missing costs stay out', async () => {
  const { store, loaded } = await openStore();
  try {
    seedAdminFixture(store);
    const insertModelCall = (
      id: bigint,
      cost: number | null,
      tokens: { readonly input: number | null; readonly output: number | null; readonly cacheRead: number | null },
    ): void => {
      store.db
        .prepare(
          `INSERT INTO model_calls(
             id, invocation_id, role, provider, model, attempt, state,
             input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, cost, created_at, finished_at
           )
           VALUES (?, NULL, 'agent', 'openai', 'gpt-4.1-mini', 1, 'success', ?, ?, ?, 0, NULL, ?, ?, ?)`,
        )
        .run(
          id,
          tokens.input,
          tokens.output,
          tokens.cacheRead,
          cost,
          '2026-09-11T00:00:00.000Z',
          '2026-09-11T00:00:01.000Z',
        );
    };
    const freeCall = 7_101n;
    const emptyFreeCall = 7_102n;
    const negativeCall = 7_103n;
    const missingCostCall = 7_104n;
    insertModelCall(freeCall, 0, { input: 100, output: 20, cacheRead: 30 });
    insertModelCall(emptyFreeCall, 0, { input: null, output: null, cacheRead: null });
    insertModelCall(negativeCall, -0.01, { input: 100, output: 20, cacheRead: 0 });
    insertModelCall(missingCostCall, null, { input: 100, output: 20, cacheRead: 0 });
    for (const id of [freeCall, freeCall, emptyFreeCall, negativeCall, missingCostCall]) {
      recordModelCallCharge(store.orm, id);
    }

    const settle = (bucketId: bigint, before: string, inputTokens: bigint): bigint => {
      const decisionId = insertPendingDecision(store, {
        bucketId,
        conversationId: T.conversation,
        mode: 'enforce',
        model: 'typesafe/jev-1.14',
        threshold: 0.5,
        historyCount: 1n,
        pendingCount: 1n,
        createdAt: before,
      });
      settleDecision(
        store,
        decisionId,
        {
          state: 'success',
          outcome: 'enter',
          probability: 0.9,
          threshold: 0.5,
          inputTokens,
          cost: 0,
          durationMs: 100n,
          errorCode: null,
          errorDetail: null,
        },
        true,
        before,
      );
      return decisionId;
    };
    const freeDecision = settle(T.bucketA, '2026-09-11T00:01:00.000Z', 321n);
    const emptyFreeDecision = settle(T.bucketB, '2026-09-11T00:02:00.000Z', 0n);

    store.db
      .prepare(
        `INSERT INTO image_generations(id, status, source, actor_kind, actor_id, actor_name, snapshot, config_version, created_at)
         VALUES ('gen-free', 'succeeded', 'agent', 'agent', 'agent:2001', 'agent',
                 '{"model":{"id":"nano","provider":"openrouter"}}', 'v1', '2026-09-11T00:03:00.000Z')`,
      )
      .run();
    const attempt = (id: string, itemIndex: number, usage: unknown): void => {
      store.db
        .prepare(
          `INSERT INTO image_generation_attempts(id, generation_id, round, item_index, status, started_at, finished_at, usage)
           VALUES (?, 'gen-free', 1, ?, 'succeeded', '2026-09-11T00:03:01.000Z', '2026-09-11T00:03:02.000Z', ?)`,
        )
        .run(id, itemIndex, JSON.stringify(usage));
      recordImageAttemptCharge(store.orm, id);
    };
    attempt('attempt-free', 0, { prompt_tokens: 5, completion_tokens: 0, cost: 0 });
    attempt('attempt-free-empty', 1, { cost: 0 });
    attempt('attempt-free-string', 2, { prompt_tokens: 5, cost: '0' });
    attempt('attempt-free-total-only', 3, { total_tokens: 12, cost: 0 });

    const subject = captureReplaySubject(store.orm, T.invocationA);
    const replay = (replayId: string, usage: Record<string, number>): void =>
      recordReplayCharge(store.orm, {
        replayId,
        subject,
        startedAt: '2026-09-11T00:04:00.000Z',
        finishedAt: '2026-09-11T00:04:01.000Z',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        usage: { input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0, ...usage },
      });
    replay('replay-free-tokens', { input: 5, cost: 0 });
    replay('replay-free-tokens', { input: 5, cost: 0 });
    replay('replay-free-empty', { cost: 0 });
    replay('replay-free-negative', { input: 5, cost: -1 });

    const refs = store.db
      .prepare(
        `SELECT source, source_ref, cost, input_tokens, output_tokens, cache_read_tokens
           FROM cost_entries
          WHERE source_ref IN (?, ?, ?, ?, ?, ?, 'attempt-free', 'attempt-free-empty', 'attempt-free-string',
                               'attempt-free-total-only', 'replay-free-tokens', 'replay-free-empty',
                               'replay-free-negative')
          ORDER BY source, source_ref`,
      )
      .all(
        freeCall.toString(),
        emptyFreeCall.toString(),
        negativeCall.toString(),
        missingCostCall.toString(),
        freeDecision.toString(),
        emptyFreeDecision.toString(),
      );
    expect(refs).toEqual([
      {
        source: 'decision',
        source_ref: freeDecision.toString(),
        cost: 0,
        input_tokens: 321n,
        output_tokens: null,
        cache_read_tokens: null,
      },
      {
        source: 'image_attempt',
        source_ref: 'attempt-free',
        cost: 0,
        input_tokens: 5n,
        output_tokens: 0n,
        cache_read_tokens: null,
      },
      {
        source: 'image_attempt',
        source_ref: 'attempt-free-total-only',
        cost: 0,
        input_tokens: null,
        output_tokens: null,
        cache_read_tokens: null,
      },
      {
        source: 'model_call',
        source_ref: freeCall.toString(),
        cost: 0,
        input_tokens: 100n,
        output_tokens: 20n,
        cache_read_tokens: 30n,
      },
      {
        source: 'replay',
        source_ref: 'replay-free-tokens',
        cost: 0,
        input_tokens: 5n,
        output_tokens: 0n,
        cache_read_tokens: 0n,
      },
    ]);
    const listed = listCosts(store.orm, { billing: 'free', as_of: null }, loaded.config);
    expect(listed.total_cost).toBe(0);
    expect(listed.items.every((item) => item.cost === 0)).toBe(true);
  } finally {
    store.close();
  }
});
