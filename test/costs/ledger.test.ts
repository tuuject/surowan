/**
 * The permanent spending ledger: every charge is copied from the record that
 * carried it, re-recording never charges twice, and the retention sweep that
 * purges invocations leaves the ledger alone while the invocation link stops
 * resolving.
 */
import { afterAll, expect, test } from 'vitest';
import { listCosts } from '../../src/ingress/admin/audit/costs.ts';
import { insertPendingDecision, settleDecision } from '../../src/orchestration/decision-gate/record.ts';
import { recordImageAttemptCharge, recordModelCallCharge, recordReplayCharge } from '../../src/store/cost-ledger.ts';
import { purgeExpiredData } from '../../src/store/store.ts';
import { seedAdminFixture } from '../fixtures/admin-seed.ts';
import { AT, T } from '../fixtures/admin-seed-data.ts';
import { cleanupSchemaDirectories, openStore } from '../schema/fixtures.ts';

afterAll(cleanupSchemaDirectories);

type Row = Record<string, unknown>;

test('a settled model call is copied with its Chat and outlives the invocation it links to', async () => {
  const { store, loaded } = await openStore();
  try {
    seedAdminFixture(store);
    const ledger = (): Row[] =>
      store.db.prepare("SELECT * FROM cost_entries WHERE source = 'model_call' ORDER BY id").all() as Row[];
    const seeded = ledger().filter((row) => row.invocation_id === T.invocationA);
    expect(seeded.map((row) => row.source_ref)).toEqual([T.modelOkA.toString(), T.modelOkB.toString()]);
    expect(seeded[0]).toMatchObject({
      role: 'agent',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      input_tokens: 1_000n,
      output_tokens: 250n,
      cache_read_tokens: 500n,
      cost: 0.0032,
      occurred_at: '2026-09-10T07:59:48.000Z',
      source_created_at: '2026-09-10T07:59:46.000Z',
      chat_id: T.chat,
      host_kind: 'telegram',
    });
    // The failed call carried no cost, so nothing was charged for it.
    expect(ledger().some((row) => row.source_ref === T.modelFailedB.toString())).toBe(false);

    // Re-recording refreshes the same row instead of charging twice.
    store.db.prepare('UPDATE model_calls SET cost = 0.01 WHERE id = ?').run(T.modelOkA);
    recordModelCallCharge(store.orm, T.modelOkA);
    recordModelCallCharge(store.orm, T.modelOkA);
    const refreshed = ledger().filter((row) => row.source_ref === T.modelOkA.toString());
    expect(refreshed).toHaveLength(1);
    expect(refreshed[0]?.cost).toBe(0.01);

    const linked = (): unknown[] =>
      listCosts(store.orm, { role: 'agent' }, loaded.config)
        .items.filter((item) => (item.invocation as { id: string } | null)?.id === T.invocationA.toString())
        .map((item) => item.invocation);
    expect(linked()).toEqual([
      { id: T.invocationA.toString(), available: true },
      { id: T.invocationA.toString(), available: true },
    ]);

    // A clock one day past the window after the seeded runs finished.
    const purgeAt = Date.parse(AT) + (loaded.config.retention.online_days + 1) * 86_400_000;
    purgeExpiredData(store.orm, loaded.config, new Date(purgeAt));
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM model_calls').get()).toEqual({ n: 0n });
    expect(ledger().filter((row) => row.invocation_id === T.invocationA)).toHaveLength(2);
    expect(linked()).toEqual([
      { id: T.invocationA.toString(), available: false },
      { id: T.invocationA.toString(), available: false },
    ]);
  } finally {
    store.close();
  }
});

test('an invocation that reused a purged id never revives the old link', async () => {
  const { store, loaded } = await openStore();
  try {
    seedAdminFixture(store);
    // Same id, different creation time: what SQLite produces after the newest row is deleted.
    store.db.prepare("UPDATE invocations SET created_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(T.invocationA);
    const items = listCosts(store.orm, { role: 'agent' }, loaded.config).items;
    const invocationA = items.filter((item) => (item.invocation as { id: string }).id === T.invocationA.toString());
    expect(invocationA.map((item) => item.invocation)).toEqual([
      { id: T.invocationA.toString(), available: false },
      { id: T.invocationA.toString(), available: false },
    ]);
  } finally {
    store.close();
  }
});

test('Decisions gate, replay and image generation charges carry their own links', async () => {
  const { store, loaded } = await openStore();
  try {
    seedAdminFixture(store);
    const decisionId = insertPendingDecision(store, {
      bucketId: T.bucketA,
      conversationId: T.conversation,
      mode: 'enforce',
      model: 'typesafe/jev-1.14',
      threshold: 0.5,
      historyCount: 3n,
      pendingCount: 1n,
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    settleDecision(
      store,
      decisionId,
      {
        state: 'success',
        outcome: 'enter',
        probability: 0.9,
        threshold: 0.5,
        inputTokens: 1_500n,
        cost: 0.0006,
        durationMs: 400n,
        errorCode: null,
        errorDetail: null,
      },
      true,
      '2026-12-10T00:00:01.000Z',
    );

    recordReplayCharge(store.orm, {
      replayId: 'replay-free',
      invocationId: T.invocationA,
      startedAt: '2026-12-11T00:00:00.000Z',
      finishedAt: '2026-12-11T00:00:05.000Z',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      usage: { input: 10, output: 2, cache_read: 0, cache_write: 0, cost: 0 },
    });
    recordReplayCharge(store.orm, {
      replayId: 'replay-paid',
      invocationId: T.invocationA,
      startedAt: '2026-12-11T01:00:00.000Z',
      finishedAt: '2026-12-11T01:00:05.000Z',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      usage: { input: 1_000, output: 200, cache_read: 300, cache_write: 0, cost: 0.02 },
    });

    store.db
      .prepare(
        `INSERT INTO image_generations(id, status, source, actor_kind, actor_id, actor_name, snapshot, config_version, created_at)
         VALUES ('gen-1', 'succeeded', 'agent', 'agent', ?, 'agent', ?, 'v1', '2026-12-12T00:00:00.000Z')`,
      )
      .run(
        `agent:${T.conversation}`,
        JSON.stringify({
          model: { id: 'nano', provider: 'openrouter', upstreamModel: 'google/gemini-2.5-flash-image' },
        }),
      );
    const attempt = (id: string, itemIndex: number, usage: unknown): void => {
      store.db
        .prepare(
          `INSERT INTO image_generation_attempts(id, generation_id, round, item_index, status, started_at, finished_at, usage)
           VALUES (?, 'gen-1', 1, ?, 'succeeded', '2026-12-12T00:00:01.000Z', '2026-12-12T00:00:30.000Z', ?)`,
        )
        .run(id, itemIndex, JSON.stringify(usage));
      recordImageAttemptCharge(store.orm, id);
    };
    attempt('attempt-paid', 0, { prompt_tokens: 12, completion_tokens: 1_290, total_tokens: 1_302, cost: 0.039 });
    attempt('attempt-unpriced', 1, { total_tokens: 1_302 });

    const items = listCosts(store.orm, { as_of: null }, loaded.config).items;
    const bySource = (source: string): Row[] => items.filter((item) => item.source === source);
    expect(bySource('decision').find((item) => item.cost === 0.0006)).toMatchObject({
      role: 'decision',
      provider: null,
      model: 'typesafe/jev-1.14',
      input_tokens: 1_500,
      invocation: null,
      image_generation: null,
      chat: { host_kind: 'telegram', telegram_chat_id: '123456789' },
    });
    expect(bySource('replay')).toEqual([
      expect.objectContaining({
        role: 'replay',
        cost: 0.02,
        occurred_at: '2026-12-11T01:00:05.000Z',
        invocation: { id: T.invocationA.toString(), available: true },
        chat: expect.objectContaining({ host_kind: 'telegram' }),
      }),
    ]);
    const generation = (item: Row): { id: string; available: boolean } | null =>
      item.image_generation as { id: string; available: boolean } | null;
    expect(bySource('image_attempt').filter((item) => generation(item)?.id === 'gen-1')).toEqual([
      expect.objectContaining({
        role: 'image_generation',
        provider: 'openrouter',
        model: 'google/gemini-2.5-flash-image',
        cost: 0.039,
        input_tokens: 12,
        output_tokens: 1_290,
        image_generation: { id: 'gen-1', available: true },
        chat: expect.objectContaining({ host_kind: 'telegram' }),
      }),
    ]);
    // The seeded attempt belongs to a generation that was deleted since.
    expect(bySource('image_attempt').find((item) => generation(item)?.id !== 'gen-1')?.image_generation).toMatchObject({
      available: false,
    });
  } finally {
    store.close();
  }
});
