/**
 * The Discord stop pass.
 *
 * Stopping an instance (a token replacement, an explicit disable or a fatal
 * Gateway close) must leave no queued Discord work behind, must interrupt the
 * running one and must return every delivery receipt that provably never
 * reached Discord to `pending`, so the reminder is delivered once an instance
 * exists again — but never twice. Telegram and Playground are the control
 * group: a Discord stop never touches their queues.
 */
import { sql } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { invocations, taskReceipts } from '../../src/store/schema/index.ts';
import {
  closeConnectionFixtures,
  type ConnectionFixture,
  openConnectionFixture,
  userOf,
} from './connection-fixtures.ts';
import { bucketState, invocationState, receiptState, seedWork } from './work-fixtures.ts';

afterEach(async () => {
  await closeConnectionFixtures();
});

interface SettledRun {
  readonly state: 'aborted' | 'completed' | 'outcome_unknown';
  readonly sideEffectStarted: boolean;
}

/** Mimics what a run persists when it ends; by default, an abort before any send. */
function settleInterrupted(
  store: ConnectionFixture['store'],
  ids: readonly bigint[],
  run: SettledRun = { state: 'aborted', sideEffectStarted: false },
): void {
  const stamp = new Date().toISOString();
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const reason = run.state === 'completed' ? 'completed' : 'discord_stopped';
  store.orm
    .update(invocations)
    .set({ state: run.state, completionReason: reason, finishedAt: stamp, sideEffectStarted: run.sideEffectStarted })
    .where(sql`id IN (${list})`)
    .run();
  store.orm
    .update(taskReceipts)
    .set({
      state: 'handled',
      handledAt: stamp,
      invocationOutcome: run.state,
      completionReason: reason,
      updatedAt: stamp,
    })
    .where(sql`invocation_id IN (${list}) AND state = 'claimed'`)
    .run();
  store.orm.run(sql`UPDATE buckets SET state = 'aborted', finished_at = ${stamp}, updated_at = ${stamp}
    WHERE state = 'running' AND id IN (SELECT bucket_id FROM invocations WHERE id IN (${list}))`);
}

/** Every row of the other hosts' seeded work, which a Discord stop must leave exactly as it was. */
function controlGroup(fixture: ConnectionFixture, seeded: ReturnType<typeof seedWork>) {
  const { store } = fixture;
  return {
    telegramBucket: bucketState(store, seeded.telegram.collectingBucket),
    telegramInvocation: invocationState(store, seeded.telegram.queuedInvocation),
    telegramReceipt: receiptState(store, seeded.telegram.receiptTask),
    playgroundBucket: bucketState(store, seeded.playground.collectingBucket),
    playgroundInvocation: invocationState(store, seeded.playground.queuedInvocation),
    playgroundReceipt: receiptState(store, seeded.playground.receiptTask),
  };
}

test('a stop expires Discord work, aborts its invocations and requeues their receipts', async () => {
  let fixture: ConnectionFixture | undefined;
  fixture = await openConnectionFixture({
    abortInvocations: (ids) => {
      if (fixture !== undefined) {
        settleInterrupted(fixture.store, ids);
      }
      return ids.length;
    },
  });
  const { store } = fixture;
  await fixture.manager.start(fixture.hooks);
  expect(fixture.status().status).toBe('connected');
  const seeded = seedWork(store);
  const before = controlGroup(fixture, seeded);

  fixture.manager.applyToken({ kind: 'disabled' });
  await fixture.waitForStatus((state) => state.status === 'disabled');
  await fixture.manager.whenIdle();

  // The instance is gone and the Scheduler gate is closed.
  expect(fixture.holder.current).toBeUndefined();
  expect(fixture.readiness.isReady()).toBe(false);
  expect(fixture.activityStops).toHaveLength(1);
  expect(fixture.links[0]?.gateway.destroyed).toBe(true);

  // Every queued Discord batch expires, including the one attached to the
  // running invocation but not injected.
  expect(bucketState(store, seeded.discord.collectingBucket)).toEqual({
    state: 'expired',
    errorCode: 'discord_stopped',
  });
  expect(bucketState(store, seeded.discord.queuedBucket)).toEqual({
    state: 'expired',
    errorCode: 'discord_stopped',
  });
  expect(bucketState(store, seeded.discord.attachedBucket)).toEqual({
    state: 'expired',
    errorCode: 'discord_stopped',
  });
  // The interrupted run's own batch closes with the stop reason as well.
  expect(bucketState(store, 902n)).toEqual({ state: 'aborted', errorCode: 'discord_stopped' });

  expect(invocationState(store, seeded.discord.queuedInvocation)).toEqual({
    state: 'aborted',
    completionReason: 'discord_stopped',
  });
  expect(invocationState(store, seeded.discord.runningInvocation)).toEqual({
    state: 'aborted',
    completionReason: 'discord_stopped',
  });
  expect(fixture.aborted).toEqual([{ ids: [seeded.discord.runningInvocation], reason: 'discord_stopped' }]);

  // Both the queued run's receipt and the interrupted run's receipt are back
  // in the queue, with the link to the aborted invocation cleared.
  for (const taskId of [seeded.discord.queuedReceiptTask, seeded.discord.runningReceiptTask]) {
    expect(receiptState(store, taskId)).toEqual({
      state: 'pending',
      invocationId: null,
      bucketId: null,
      claimedAt: null,
      handledAt: null,
      cancelReason: null,
    });
  }

  // The control group: neither Telegram's nor a room's queue is Discord's business.
  expect(controlGroup(fixture, seeded)).toEqual(before);
  expect(before.telegramBucket).toEqual({ state: 'collecting', errorCode: null });
  expect(before.playgroundInvocation).toEqual({ state: 'queued', completionReason: null });
  expect(before.telegramReceipt).toMatchObject({ state: 'claimed', invocationId: seeded.telegram.queuedInvocation });

  expect(fixture.logged('discord_stopped')[0]).toMatchObject({
    reason: 'discord_stopped',
    expired_buckets: 3,
    aborted_invocations: 1,
    interrupted_invocations: 1,
  });
});

test('an interrupted run that never settles is logged and keeps its claim', async () => {
  const fixture = await openConnectionFixture({ abortGraceMs: 20 });
  const { store } = fixture;
  await fixture.manager.start(fixture.hooks);
  const seeded = seedWork(store);

  fixture.manager.applyToken({ kind: 'disabled' });
  await fixture.waitForStatus((state) => state.status === 'disabled');
  await fixture.manager.whenIdle();

  // The run ignores the abort in this fixture; the stop does not wait forever.
  expect(fixture.logged('discord_invocation_stop_timeout')).toHaveLength(1);
  expect(invocationState(store, seeded.discord.runningInvocation)).toMatchObject({ state: 'running' });
  // It may still send, so its delivery is not handed to a second run: the
  // run's own terminal write settles the receipt.
  expect(receiptState(store, seeded.discord.runningReceiptTask)).toMatchObject({
    state: 'claimed',
    invocationId: seeded.discord.runningInvocation,
  });
  // A queued invocation's receipt is requeued immediately, independently of
  // what the running one does.
  expect(receiptState(store, seeded.discord.queuedReceiptTask)).toMatchObject({ state: 'pending', invocationId: null });
});

test.each([
  { label: 'finished on its own before the abort landed', run: { state: 'completed', sideEffectStarted: true } },
  { label: 'was aborted after it had started a send', run: { state: 'aborted', sideEffectStarted: true } },
  { label: 'ended with an unknown send outcome', run: { state: 'outcome_unknown', sideEffectStarted: true } },
] as const)('a run that $label keeps its delivered receipt', async ({ run }) => {
  let fixture: ConnectionFixture | undefined;
  fixture = await openConnectionFixture({
    abortInvocations: (ids) => {
      if (fixture !== undefined) {
        settleInterrupted(fixture.store, ids, run);
      }
      return ids.length;
    },
  });
  const { store } = fixture;
  await fixture.manager.start(fixture.hooks);
  const seeded = seedWork(store);

  fixture.manager.applyToken({ kind: 'disabled' });
  await fixture.waitForStatus((state) => state.status === 'disabled');
  await fixture.manager.whenIdle();

  // Re-queueing this receipt would deliver the reminder a second time once an
  // instance is back.
  expect(receiptState(store, seeded.discord.runningReceiptTask)).toMatchObject({
    state: 'handled',
    invocationId: seeded.discord.runningInvocation,
  });
  // The never-started queued run's receipt is still safe to deliver again.
  expect(receiptState(store, seeded.discord.queuedReceiptTask)).toMatchObject({ state: 'pending', invocationId: null });
});

test('replacing a token stops the old instance work before the new one starts', async () => {
  const fixture = await openConnectionFixture();
  const { store } = fixture;
  await fixture.manager.start(fixture.hooks);
  const seeded = seedWork(store);
  const before = controlGroup(fixture, seeded);

  fixture.manager.applyToken({ kind: 'token', token: 'replacement-token' });
  await fixture.waitForStatus(
    (state) => state.status === 'connected' && state.bot?.id === userOf('replacement-token').id,
  );
  await fixture.manager.whenIdle();

  expect(fixture.links[0]?.gateway.destroyed).toBe(true);
  expect(fixture.links[1]?.gateway.connectCalls).toBe(1);
  expect(bucketState(store, seeded.discord.queuedBucket)).toEqual({ state: 'expired', errorCode: 'discord_stopped' });
  expect(receiptState(store, seeded.discord.queuedReceiptTask)).toMatchObject({ state: 'pending', invocationId: null });
  expect(invocationState(store, seeded.discord.queuedInvocation)).toMatchObject({ state: 'aborted' });
  expect(controlGroup(fixture, seeded)).toEqual(before);
  // A fresh connection is ready again, so queued Discord work may resume.
  expect(fixture.readiness.isReady()).toBe(true);
});

test('a process shutdown never invalidates stored work: restart recovers it', async () => {
  const fixture = await openConnectionFixture();
  const { store } = fixture;
  await fixture.manager.start(fixture.hooks);
  const seeded = seedWork(store);
  const before = {
    collecting: bucketState(store, seeded.discord.collectingBucket),
    queued: bucketState(store, seeded.discord.queuedBucket),
    invocation: invocationState(store, seeded.discord.queuedInvocation),
    receipt: receiptState(store, seeded.discord.queuedReceiptTask),
    running: invocationState(store, seeded.discord.runningInvocation),
  };

  await fixture.manager.shutdown();

  // The session is closed and activity stopped, but not a single row moved,
  // and nobody was asked to abort a run.
  expect(fixture.links[0]?.gateway.destroyed).toBe(true);
  expect(fixture.holder.current).toBeUndefined();
  expect(fixture.aborted).toEqual([]);
  expect(fixture.logged('discord_stopped')).toEqual([]);
  expect({
    collecting: bucketState(store, seeded.discord.collectingBucket),
    queued: bucketState(store, seeded.discord.queuedBucket),
    invocation: invocationState(store, seeded.discord.queuedInvocation),
    receipt: receiptState(store, seeded.discord.queuedReceiptTask),
    running: invocationState(store, seeded.discord.runningInvocation),
  }).toEqual(before);
  expect(before.collecting).toEqual({ state: 'collecting', errorCode: null });
});

test('a stop with nothing running aborts nobody and still expires the queue', async () => {
  const fixture = await openConnectionFixture();
  await fixture.manager.start(fixture.hooks);
  // Seed only a queued batch, no running invocation.
  const seeded = seedWork(fixture.store);
  fixture.store.orm.run(
    sql`UPDATE invocations SET state = 'completed', finished_at = ${new Date().toISOString()} WHERE id = ${seeded.discord.runningInvocation}`,
  );

  fixture.manager.applyToken({ kind: 'disabled' });
  await fixture.manager.whenIdle();

  expect(fixture.aborted).toEqual([]);
  expect(bucketState(fixture.store, seeded.discord.queuedBucket)).toMatchObject({ state: 'expired' });
});

test('an invocation id another host took over while the stop waited is neither stamped nor restored', async () => {
  let fixture: ConnectionFixture | undefined;
  fixture = await openConnectionFixture({
    abortInvocations: () => {
      // The run the stop signalled ended and its row is gone; a room's invocation
      // reused the id and has aborted without a side effect, which is exactly the
      // shape a restore pass treats as "never delivered".
      const stamp = new Date().toISOString();
      fixture?.store.orm.run(sql`INSERT INTO buckets (id, conversation_id, state, kind, first_received_at, deadline_at, created_at, updated_at)
        VALUES (804, 800, 'aborted', 'realtime', ${stamp}, ${stamp}, ${stamp}, ${stamp})`);
      fixture?.store.orm.run(sql`UPDATE invocations
        SET conversation_id = 800, bucket_id = 804, state = 'aborted', completion_reason = 'fixture',
            side_effect_started = 0, finished_at = ${stamp}
        WHERE id = 902`);
      fixture?.store.orm.run(sql`UPDATE task_receipts SET invocation_id = 902, bucket_id = 804, state = 'claimed'
        WHERE task_id = 800`);
      return 1;
    },
  });
  const { store } = fixture;
  await fixture.manager.start(fixture.hooks);
  const seeded = seedWork(store);

  fixture.manager.applyToken({ kind: 'disabled' });
  await fixture.waitForStatus((state) => state.status === 'disabled');
  await fixture.manager.whenIdle();

  // The room's receipt is exactly as the room left it, and its bucket carries no Discord reason.
  expect(receiptState(store, seeded.playground.receiptTask)).toMatchObject({
    state: 'claimed',
    invocationId: 902n,
    bucketId: 804n,
  });
  expect(bucketState(store, 804n)).toEqual({ state: 'aborted', errorCode: null });
});

test('the wait for interrupted runs ignores an id that now belongs to a running room invocation', async () => {
  let fixture: ConnectionFixture | undefined;
  fixture = await openConnectionFixture({
    abortGraceMs: 2_000,
    abortInvocations: () => {
      const stamp = new Date().toISOString();
      fixture?.store.orm.run(sql`INSERT INTO buckets (id, conversation_id, state, kind, first_received_at, deadline_at, created_at, updated_at)
        VALUES (804, 800, 'running', 'realtime', ${stamp}, ${stamp}, ${stamp}, ${stamp})`);
      // The Discord run ended and a room's run took over its id; it stays running throughout.
      fixture?.store.orm.run(sql`UPDATE invocations SET conversation_id = 800, bucket_id = 804, started_at = ${stamp}
        WHERE id = 902`);
      return 1;
    },
  });
  await fixture.manager.start(fixture.hooks);
  seedWork(fixture.store);
  const started = Date.now();

  fixture.manager.applyToken({ kind: 'disabled' });
  await fixture.waitForStatus((state) => state.status === 'disabled', 4_000);
  await fixture.manager.whenIdle();

  // The ignored run returns at once; waiting for it would burn the 2 s abort
  // grace. The bound is 1.9 s, just under that grace, so the wrong behaviour
  // still fails while a worker scheduled late under parallel load does not.
  expect(Date.now() - started).toBeLessThan(1_900);
  expect(fixture.logged('discord_invocation_stop_timeout')).toEqual([]);
  expect(invocationState(fixture.store, 902n)).toMatchObject({ state: 'running' });
});
