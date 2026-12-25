/**
 * Live connection readiness for Discord: a process keeps serving its other
 * hosts while Discord is disabled, misconfigured, still connecting or being
 * switched to another token.
 *
 * The Scheduler and the image worker ask the readiness gate on every pass, so
 * Discord work stays exactly where it is (not launched, not failed, not
 * claimed) until an instance reports an identity and no transition is open;
 * Telegram and Playground work is never affected.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import type { HostKind } from '../../src/platform/im-host/identity.ts';
import { generationEligibilityForHosts } from '../../src/plugins/image/conversations.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { PlaygroundStore } from '../../src/store/playground/index.ts';
import { buckets, chats, conversations, invocations, longTasks, taskReceipts } from '../../src/store/schema/index.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import {
  type ConnectionFixture,
  closeConnectionFixtures,
  openConnectionFixture,
  restUnreachable,
  userOf,
  waitsForAbort,
} from './connection-fixtures.ts';

afterEach(closeConnectionFixtures);

const HOSTS: readonly HostKind[] = ['telegram', 'playground', 'discord'];

/** The configured Discord channel as a Chat with a Conversation. */
function seedDiscordChat(f: ConnectionFixture, conversationId = 900n): void {
  const now = new Date().toISOString();
  f.store.orm
    .insert(chats)
    .values({
      id: conversationId,
      hostKind: 'discord',
      hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID),
      canonicalChatId: BigInt(TEST_DISCORD_CHANNEL_ID),
      type: 'group',
      updatedAt: now,
    })
    .run();
  f.store.orm
    .insert(conversations)
    .values({ id: conversationId, chatId: conversationId, createdAt: now, updatedAt: now })
    .run();
}

function seedQueuedInvocation(f: ConnectionFixture, id: bigint, conversationId = 900n): void {
  const now = new Date().toISOString();
  f.store.orm
    .insert(buckets)
    .values({
      id,
      conversationId,
      state: 'queued',
      kind: 'realtime',
      firstReceivedAt: now,
      deadlineAt: now,
      queuedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  f.store.orm
    .insert(invocations)
    .values({
      id,
      bucketId: id,
      conversationId,
      state: 'queued',
      configHash: 'fixture',
      promptVersion: 1n,
      createdAt: now,
    })
    .run();
}

function schedulerFor(f: ConnectionFixture, launched: bigint[]): BucketScheduler {
  return new BucketScheduler(
    f.store,
    f.configStore,
    async (invocationId) => {
      launched.push(invocationId);
      return { state: 'completed', reason: 'test' };
    },
    undefined,
    new LongTaskService(f.store.orm, undefined, HOSTS),
    undefined,
    HOSTS,
    undefined,
    // The composition root's gate: the rooms are always ready, Discord asks its manager.
    (host) => host !== 'discord' || f.readiness.isReady(),
  );
}

async function until(predicate: () => boolean, timeoutMilliseconds = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('timed out waiting for the scheduler');
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const invocationState = (f: ConnectionFixture, id: bigint): string | undefined =>
  f.store.orm.select({ state: invocations.state }).from(invocations).where(eq(invocations.id, id)).get()?.state;

const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 200));

test('Discord work waits for a connection and runs once one is ready', async () => {
  const f = await openConnectionFixture({ token: 'absent' });
  seedDiscordChat(f);
  seedQueuedInvocation(f, 900n);
  await f.manager.start(f.hooks);
  expect(f.status().status).toBe('disabled');
  const launched: bigint[] = [];
  const scheduler = schedulerFor(f, launched);
  scheduler.start();
  try {
    await quiet();
    expect(launched).toEqual([]);
    expect(invocationState(f, 900n)).toBe('queued');

    f.manager.applyToken({ kind: 'token', token: 'late-token' });
    await f.manager.whenIdle();
    scheduler.wake();
    await until(() => launched.length === 1);
    expect(launched[0]).toBe(900n);
    await until(() => invocationState(f, 900n) === 'completed');
  } finally {
    await scheduler.stop(1_000);
  }
});

test('no Discord work is scheduled while a token switch is in progress', async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await openConnectionFixture({
    user: [
      async (token) => userOf(token),
      async (token) => {
        await gate;
        return userOf(token);
      },
    ],
  });
  seedDiscordChat(f);
  await f.manager.start(f.hooks);
  expect(f.readiness.isReady()).toBe(true);
  const launched: bigint[] = [];
  const scheduler = schedulerFor(f, launched);
  scheduler.start();
  try {
    // The old session is stopped and the new token is being checked: the gate is shut.
    f.manager.applyToken({ kind: 'token', token: 'switched-token' });
    await until(() => f.links.length === 2);
    expect(f.readiness.isReady()).toBe(false);
    // Work that commits during the transition is not the old bot's to run, nor the new one's yet.
    seedQueuedInvocation(f, 901n);
    scheduler.wake();
    await quiet();
    expect(launched).toEqual([]);
    expect(invocationState(f, 901n)).toBe('queued');

    release?.();
    await f.manager.whenIdle();
    scheduler.wake();
    await until(() => launched.length === 1);
    expect(launched[0]).toBe(901n);
  } finally {
    release?.();
    await scheduler.stop(1_000);
  }
});

test('no Discord work is scheduled while the connection retries', async () => {
  const f = await openConnectionFixture({
    sleep: waitsForAbort,
    user: [
      async () => {
        throw restUnreachable();
      },
      async (token) => userOf(token),
    ],
  });
  seedDiscordChat(f);
  seedQueuedInvocation(f, 900n);
  await f.manager.start(f.hooks);
  expect(f.status().status).toBe('network_error');
  const launched: bigint[] = [];
  const scheduler = schedulerFor(f, launched);
  scheduler.start();
  try {
    await quiet();
    // A startup network failure carries no bot, so the instance is not ready.
    expect(launched).toEqual([]);
    expect(invocationState(f, 900n)).toBe('queued');
  } finally {
    await scheduler.stop(1_000);
  }
});

test('startup recovery closes a dead process run although Discord is not ready yet', async () => {
  const f = await openConnectionFixture({ token: 'absent' });
  seedDiscordChat(f);
  seedQueuedInvocation(f, 900n);
  // What a killed process leaves behind: its run is still `running`.
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  f.store.orm
    .insert(buckets)
    .values({
      id: 901n,
      conversationId: 900n,
      state: 'running',
      kind: 'realtime',
      firstReceivedAt: startedAt,
      deadlineAt: startedAt,
      createdAt: startedAt,
      updatedAt: startedAt,
    })
    .run();
  f.store.orm
    .insert(invocations)
    .values({
      id: 901n,
      bucketId: 901n,
      conversationId: 900n,
      state: 'running',
      configHash: 'fixture',
      promptVersion: 1n,
      startedAt,
      createdAt: startedAt,
    })
    .run();
  await f.manager.start(f.hooks);
  const launched: bigint[] = [];
  const scheduler = schedulerFor(f, launched);
  scheduler.start();
  try {
    expect(
      f.store.orm
        .select({ state: invocations.state, reason: invocations.completionReason })
        .from(invocations)
        .where(eq(invocations.id, 901n))
        .get(),
    ).toEqual({ state: 'aborted', reason: 'process_restart' });
    // Fresh queued work is not the dead process's to close; it waits.
    expect(invocationState(f, 900n)).toBe('queued');
    expect(launched).toEqual([]);
  } finally {
    await scheduler.stop(1_000);
  }
});

test('a due Discord timer completes but its receipt stays pending until ready', async () => {
  const f = await openConnectionFixture({ token: 'absent' });
  seedDiscordChat(f);
  await f.manager.start(f.hooks);
  const tasks = new LongTaskService(f.store.orm, undefined, HOSTS);
  const scheduledAt = new Date(Date.now() - 60_000).toISOString();
  const created = tasks.scoped('alarm', 900n).create({ payload: { summary: 'wake up' }, scheduledAt });
  const launched: bigint[] = [];
  const scheduler = schedulerFor(f, launched);
  const receiptState = (): string | undefined =>
    f.store.orm
      .select({ state: taskReceipts.state })
      .from(taskReceipts)
      .where(eq(taskReceipts.taskId, created.taskId))
      .get()?.state;
  scheduler.start();
  try {
    await until(
      () =>
        f.store.orm.select({ state: longTasks.state }).from(longTasks).where(eq(longTasks.id, created.taskId)).get()
          ?.state === 'completed',
    );
    await until(() => receiptState() === 'pending');
    expect(launched).toEqual([]);
    expect(f.store.orm.select().from(invocations).all()).toHaveLength(0);

    f.manager.applyToken({ kind: 'token', token: 'late-token' });
    await f.manager.whenIdle();
    scheduler.wake();
    await until(() => launched.length === 1);
    await until(() => receiptState() === 'handled');
    expect(f.store.orm.select().from(invocations).all()[0]?.conversationId).toBe(900n);
  } finally {
    await scheduler.stop(1_000);
  }
});

test('a Playground room still runs while Discord is not ready', async () => {
  const f = await openConnectionFixture({ token: 'absent' });
  seedDiscordChat(f);
  await f.manager.start(f.hooks);
  const playground = new PlaygroundStore(f.store.orm);
  const room = playground.createRoom({ title: 'Room', members: [{ name: 'Ada' }] });
  playground.submit(room.chatId, { requestKey: 'room-1', senderId: room.members[0]!.senderId, text: 'hello' });
  const release = playground.release(room.chatId, {
    releaseKey: 'release-1',
    revision: playground.room(room.chatId).revision,
  });
  const launched: bigint[] = [];
  const scheduler = schedulerFor(f, launched);
  scheduler.start();
  try {
    await until(() => launched.length === 1);
    expect(launched[0]).toBe(release.invocationId);
  } finally {
    await scheduler.stop(1_000);
  }
});

test('image work for the unready Discord host stays ineligible until it is ready', async () => {
  const f = await openConnectionFixture({ token: 'absent' });
  seedDiscordChat(f);
  await f.manager.start(f.hooks);
  const eligible = generationEligibilityForHosts(
    f.store.orm,
    HOSTS,
    (host) => host !== 'discord' || f.readiness.isReady(),
  );

  expect(eligible({ id: 'g1', actorId: 'agent:900' })).toBe(false);
  expect(eligible({ id: 'g2', actorId: 'admin:root' })).toBe(true);

  f.manager.applyToken({ kind: 'token', token: 'late-token' });
  await f.manager.whenIdle();
  expect(eligible({ id: 'g1', actorId: 'agent:900' })).toBe(true);
});

test('readiness closes the moment a different token is applied, before the queued switch runs', async () => {
  const f = await openConnectionFixture();
  seedDiscordChat(f);
  await f.manager.start(f.hooks);
  expect(f.readiness.isReady()).toBe(true);
  const launched: bigint[] = [];
  const scheduler = schedulerFor(f, launched);
  scheduler.start();
  try {
    f.manager.applyToken({ kind: 'token', token: 'switched-token' });
    // No await: a scheduler pass that was already queued runs against the new
    // configuration with the old instance still installed.
    expect(f.readiness.isReady()).toBe(false);
    seedQueuedInvocation(f, 901n);
    scheduler.wake();
    await quiet();
    // Nothing ran, and the switch's stop pass retired the work the old bot had not started.
    expect(launched).toEqual([]);
    expect(invocationState(f, 901n)).not.toBe('running');
  } finally {
    await scheduler.stop(1_000);
  }
});

test('readiness stays open when the installed token is applied again with nothing pending', async () => {
  const f = await openConnectionFixture();
  await f.manager.start(f.hooks);

  f.manager.applyToken({ kind: 'token', token: f.token });

  expect(f.readiness.isReady()).toBe(true);
  expect(f.links).toHaveLength(1);
});

test('readiness closes when shutdown starts, stays closed through a blocked Gateway close, and work stays unclaimed', async () => {
  let closed: (() => void) | undefined;
  const closing = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const f = await openConnectionFixture({
    stopTimeoutMs: 10_000,
    connect: [
      async (gateway) => {
        gateway.ready();
        gateway.destroy = async () => {
          gateway.destroyCount += 1;
          gateway.listener = undefined;
          await closing;
        };
      },
    ],
  });
  seedDiscordChat(f);
  await f.manager.start(f.hooks);
  expect(f.readiness.isReady()).toBe(true);
  const launched: bigint[] = [];
  const scheduler = schedulerFor(f, launched);
  scheduler.start();
  try {
    const shutdown = f.manager.shutdown();
    expect(f.readiness.isReady()).toBe(false);
    await until(() => f.links[0]?.gateway.destroyCount === 1);
    // The Gateway is still closing: the instance must not be handed any work.
    seedQueuedInvocation(f, 901n);
    scheduler.wake();
    await quiet();
    expect(f.readiness.isReady()).toBe(false);
    expect(launched).toEqual([]);
    expect(invocationState(f, 901n)).toBe('queued');

    closed?.();
    await shutdown;
    // Settling the last transition never reopens the gate of a manager that is gone.
    expect(f.readiness.isReady()).toBe(false);
    scheduler.wake();
    await quiet();
    expect(launched).toEqual([]);
  } finally {
    closed?.();
    await scheduler.stop(1_000);
  }
});
