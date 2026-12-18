/**
 * The permanent spending ledger: every charge is copied from the record that
 * carried it, re-recording never charges twice, and the retention sweep that
 * purges invocations leaves the ledger alone while the invocation link stops
 * resolving.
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
import { chats, conversations } from '../../src/store/schema/index.ts';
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

    const subject = captureReplaySubject(store.orm, T.invocationA);
    recordReplayCharge(store.orm, {
      replayId: 'replay-free',
      subject,
      startedAt: '2026-12-11T00:00:00.000Z',
      finishedAt: '2026-12-11T00:00:05.000Z',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      usage: { input: 10, output: 2, cache_read: 0, cache_write: 0, cost: 0 },
    });
    recordReplayCharge(store.orm, {
      replayId: 'replay-paid',
      subject,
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
    const attempt = (id: string, itemIndex: number, usage: unknown, status = 'succeeded'): void => {
      store.db
        .prepare(
          `INSERT INTO image_generation_attempts(id, generation_id, round, item_index, status, started_at, finished_at, usage)
           VALUES (?, 'gen-1', 1, ?, ?, '2026-12-12T00:00:01.000Z', '2026-12-12T00:00:30.000Z', ?)`,
        )
        .run(id, itemIndex, status, JSON.stringify(usage));
      recordImageAttemptCharge(store.orm, id);
    };
    attempt('attempt-paid', 0, { prompt_tokens: 12, completion_tokens: 1_290, total_tokens: 1_302, cost: 0.039 });
    attempt('attempt-unpriced', 1, { total_tokens: 1_302 });
    // The provider answered, so the call was billed, but its image could not be stored.
    attempt('attempt-unstorable', 2, { total_tokens: 1_302, cost: 0.004 }, 'failed');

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
      expect.objectContaining({
        role: 'replay',
        cost: 0,
        input_tokens: 10,
        output_tokens: 2,
        invocation: { id: T.invocationA.toString(), available: true },
        chat: expect.objectContaining({ host_kind: 'telegram' }),
      }),
    ]);
    const generation = (item: Row): { id: string; available: boolean } | null =>
      item.image_generation as { id: string; available: boolean } | null;
    expect(bySource('image_attempt').filter((item) => generation(item)?.id === 'gen-1')).toEqual([
      expect.objectContaining({
        role: 'image_generation',
        cost: 0.004,
        image_generation: { id: 'gen-1', available: true },
      }),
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

/** A Chat and Conversation that took over ids after the fixture's own were deleted. */
function seedSuccessorChat(store: Awaited<ReturnType<typeof openStore>>['store'], createdAt: string): void {
  store.orm
    .insert(chats)
    .values({
      hostKind: 'telegram',
      id: 1_999n,
      hostChatId: 987_654_321n,
      canonicalChatId: 987_654_321n,
      type: 'group',
      title: 'Successor Chat',
      updatedAt: createdAt,
    })
    .run();
  store.orm
    .insert(conversations)
    .values({ id: 2_999n, chatId: 1_999n, messageThreadId: 0n, createdAt, updatedAt: createdAt })
    .run();
}

test('a replay charge links the invocation and Chat it started from, never a successor', async () => {
  const { store, loaded } = await openStore();
  try {
    seedAdminFixture(store);
    const replayed = (replayId: string, subject: ReturnType<typeof captureReplaySubject>): void =>
      recordReplayCharge(store.orm, {
        replayId,
        subject,
        startedAt: '2026-12-11T00:00:00.000Z',
        finishedAt: '2026-12-11T00:03:00.000Z',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        usage: { input: 1_000, output: 200, cache_read: 0, cache_write: 0, cost: 0.01 },
      });
    const createdAt = (id: bigint): string =>
      (store.db.prepare('SELECT created_at FROM invocations WHERE id = ?').get(id) as { created_at: string })
        .created_at;
    const createdA = createdAt(T.invocationA);
    const createdB = createdAt(T.invocationB);
    const subjectA = captureReplaySubject(store.orm, T.invocationA);
    const subjectB = captureReplaySubject(store.orm, T.invocationB);

    // While the replays ran, invocation A's id went to a new invocation in another Chat...
    seedSuccessorChat(store, '2026-12-11T00:01:00.000Z');
    store.db
      .prepare('UPDATE invocations SET created_at = ?, conversation_id = ? WHERE id = ?')
      .run('2026-12-11T00:01:30.000Z', 2_999n, T.invocationA);
    // ...and invocation B was deleted outright.
    store.db
      .prepare('DELETE FROM host_sends WHERE tool_call_id IN (SELECT id FROM tool_calls WHERE invocation_id = ?)')
      .run(T.invocationB);
    store.db
      .prepare('UPDATE conversation_contexts SET active_invocation_id = NULL WHERE active_invocation_id = ?')
      .run(T.invocationB);
    store.db.prepare('DELETE FROM invocations WHERE id = ?').run(T.invocationB);
    replayed('replay-reused', subjectA);
    replayed('replay-vanished', subjectB);

    const rows = store.db
      .prepare(
        `SELECT source_ref, invocation_id, invocation_created_at, chat_id, chat_title
           FROM cost_entries WHERE source = 'replay' ORDER BY source_ref`,
      )
      .all();
    expect(rows).toEqual([
      {
        source_ref: 'replay-reused',
        invocation_id: T.invocationA,
        invocation_created_at: createdA,
        chat_id: T.chat,
        chat_title: 'Surowan Test Group',
      },
      {
        source_ref: 'replay-vanished',
        invocation_id: T.invocationB,
        invocation_created_at: createdB,
        chat_id: T.chat,
        chat_title: 'Surowan Test Group',
      },
    ]);
    const items = listCosts(store.orm, { role: 'replay' }, loaded.config).items;
    expect(items.map((item) => item.invocation)).toEqual([
      { id: T.invocationB.toString(), available: false },
      { id: T.invocationA.toString(), available: false },
    ]);
  } finally {
    store.close();
  }
});

test('an image attempt never takes the Chat of a Conversation created after its generation', async () => {
  const { store, loaded } = await openStore();
  try {
    seedAdminFixture(store);
    // The generation's Conversation was deleted with its Chat; a later Conversation reused the id.
    seedSuccessorChat(store, '2026-12-12T00:00:10.000Z');
    const generations = { 'gen-orphan': '2026-12-12T00:00:00.000Z', 'gen-current': '2026-12-12T00:00:20.000Z' };
    for (const [generation, createdAt] of Object.entries(generations)) {
      store.db
        .prepare(
          `INSERT INTO image_generations(id, status, source, actor_kind, actor_id, actor_name, snapshot, config_version, created_at)
           VALUES (?, 'succeeded', 'agent', 'agent', 'agent:2999', 'agent', ?, 'v1', ?)`,
        )
        .run(generation, JSON.stringify({ model: { id: 'nano', provider: 'openrouter' } }), createdAt);
      store.db
        .prepare(
          `INSERT INTO image_generation_attempts(id, generation_id, round, item_index, status, started_at, finished_at, usage)
           VALUES (?, ?, 1, 0, 'succeeded', '2026-12-12T00:00:30.000Z', '2026-12-12T00:00:40.000Z', '{"cost":0.04}')`,
        )
        .run(`${generation}-attempt`, generation);
      recordImageAttemptCharge(store.orm, `${generation}-attempt`);
    }
    const chatOf = (generation: string): unknown =>
      listCosts(store.orm, { role: 'image_generation' }, loaded.config).items.find(
        (item) => (item.image_generation as { id: string } | null)?.id === generation,
      )?.chat;
    expect(chatOf('gen-orphan')).toBeNull();
    expect(chatOf('gen-current')).toMatchObject({ title: 'Successor Chat' });
  } finally {
    store.close();
  }
});
