/**
 * Chats coming and going in the published configuration, per host.
 *
 * A configured id is only unique inside its own host, so every list of added,
 * removed or toggled Chats carries its host, and stopping a removed Discord
 * Chat touches that Chat's work and nothing else: not Telegram's, not a room's,
 * not even a Telegram Chat that happens to share the numeric id. The stored
 * history stays; only an explicit Admin deletion removes it.
 */
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import {
  addedChatIds,
  applyGroupMemoryToggles,
  conversationIdsForChats,
  conversationIdsForChatRefs,
  type InvocationStopper,
  removedChatIds,
  stopRemovedChats,
  toggledGroupMemoryChats,
} from '../../src/adapters/local-monolith/runtime/chat-lifecycle.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { chats, conversations, longTasks, messages } from '../../src/store/schema/index.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import {
  bucketState,
  closeConnectionFixtures,
  invocationState,
  openConnectionFixture,
  receiptState,
  seedWork,
} from './connection-fixtures.ts';

afterEach(closeConnectionFixtures);

const SECOND_CHANNEL_ID = '1122334455667788991';
function configs(f: Awaited<ReturnType<typeof openConnectionFixture>>) {
  const previous = f.configStore.current().config;
  const without = structuredClone(previous);
  without.discord.chats = [];
  const withSecond = structuredClone(previous);
  withSecond.discord.chats = [...previous.discord.chats, { id: SECOND_CHANNEL_ID, instructions: '' }];
  return { previous, without, withSecond };
}

test('added and removed Chats are listed per host and never mix', async () => {
  const f = await openConnectionFixture();
  const { previous, without, withSecond } = configs(f);

  expect(removedChatIds('discord', previous, without)).toEqual([BigInt(TEST_DISCORD_CHANNEL_ID)]);
  expect(removedChatIds('telegram', previous, without)).toEqual([]);
  expect(addedChatIds('discord', previous, withSecond)).toEqual([BigInt(SECOND_CHANNEL_ID)]);
  expect(addedChatIds('telegram', previous, withSecond)).toEqual([]);
  // A Snowflake above 2^53 survives the list exactly.
  expect(removedChatIds('discord', previous, without)[0]?.toString()).toBe(TEST_DISCORD_CHANNEL_ID);
  // Nothing changed, nothing listed.
  expect(removedChatIds('discord', previous, previous)).toEqual([]);
  expect(addedChatIds('discord', previous, previous)).toEqual([]);
});

test('a removed Discord Chat stops its runs and tasks, keeps its data and leaves other hosts alone', async () => {
  const f = await openConnectionFixture();
  const seeded = seedWork(f.store);
  const { without } = configs(f);
  const tasks = new LongTaskService(f.store.orm, undefined, ['telegram', 'playground', 'discord']);
  // A future timer of the Discord Chat and one of the Telegram Chat: only the first is cancelled.
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const timer = (id: bigint, conversationId: bigint) => ({
    id,
    pluginId: 'alarm',
    conversationId,
    payloadJson: '{"summary":"later"}',
    state: 'waiting' as const,
    scheduledAt: future,
    timerResultJson: '{"summary":"later"}',
    deliveryJson: '{"bypassDailyBudget":false}',
    createdAt: future,
    updatedAt: future,
  });
  f.store.orm
    .insert(longTasks)
    .values([timer(990n, 900n), timer(991n, 910n)])
    .run();
  const stamp = new Date().toISOString();
  f.store.orm
    .insert(messages)
    .values({
      chatId: 900n,
      conversationId: 900n,
      hostKind: 'discord',
      messageNo: 1n,
      sentAt: stamp,
      receivedAt: stamp,
    })
    .run();
  const aborted: { ids: readonly bigint[]; reason: string }[] = [];
  const forgotten: bigint[] = [];

  const stopped = stopRemovedChats(
    f.store,
    tasks,
    (ids, reason) => {
      aborted.push({ ids, reason });
      return ids.length;
    },
    (conversationId) => forgotten.push(conversationId),
    'discord',
    [BigInt(TEST_DISCORD_CHANNEL_ID)],
    without,
  );

  expect(stopped).toEqual({ invocations: 1, tasks: 1 });
  expect(aborted).toEqual([{ ids: [seeded.discord.runningInvocation], reason: 'chat_removed' }]);
  expect(forgotten).toEqual([900n]);
  // Everything queued for the Chat is closed with the removal as its reason.
  expect(bucketState(f.store, seeded.discord.collectingBucket)).toEqual({
    state: 'aborted',
    errorCode: 'chat_removed',
  });
  expect(bucketState(f.store, seeded.discord.queuedBucket)).toEqual({ state: 'aborted', errorCode: 'chat_removed' });
  expect(invocationState(f.store, seeded.discord.queuedInvocation)).toEqual({
    state: 'aborted',
    completionReason: 'chat_removed',
  });
  expect(receiptState(f.store, seeded.discord.queuedReceiptTask)).toMatchObject({
    state: 'suppressed',
    cancelReason: 'chat_removed',
  });
  // The timer was cancelled; the other host's timer was not.
  const stateOf = (id: bigint) => f.store.orm.select().from(longTasks).where(eq(longTasks.id, id)).get()?.state;
  expect(stateOf(990n)).toBe('cancelled');
  expect(stateOf(991n)).toBe('waiting');
  // The control group and the stored history are untouched.
  expect(bucketState(f.store, seeded.telegram.collectingBucket)).toEqual({ state: 'collecting', errorCode: null });
  expect(invocationState(f.store, seeded.telegram.queuedInvocation)).toEqual({
    state: 'queued',
    completionReason: null,
  });
  expect(bucketState(f.store, seeded.playground.collectingBucket)).toEqual({ state: 'collecting', errorCode: null });
  expect(f.store.orm.select().from(chats).where(eq(chats.id, 900n)).all()).toHaveLength(1);
  expect(f.store.orm.select().from(conversations).where(eq(conversations.id, 900n)).all()).toHaveLength(1);
  expect(f.store.orm.select().from(messages).where(eq(messages.chatId, 900n)).all()).toHaveLength(1);
});

test('running the removal again for the same configuration stops nothing twice', async () => {
  const f = await openConnectionFixture();
  seedWork(f.store);
  const { without } = configs(f);
  const tasks = new LongTaskService(f.store.orm, undefined, ['telegram', 'playground', 'discord']);
  const aborted: bigint[][] = [];
  const run = () =>
    stopRemovedChats(
      f.store,
      tasks,
      (ids) => {
        aborted.push([...ids]);
        return ids.length;
      },
      () => undefined,
      'discord',
      [BigInt(TEST_DISCORD_CHANNEL_ID)],
      without,
    );

  expect(run().invocations).toBe(1);
  // The aborted run settled in the meantime, as a real handler would persist.
  f.store.orm.run(sql`UPDATE invocations SET state = 'aborted' WHERE state = 'running'`);
  const second = run();

  expect(second).toEqual({ invocations: 0, tasks: 0 });
  expect(aborted).toHaveLength(2);
});

test('a Chat that configuration still allows is not stopped', async () => {
  const f = await openConnectionFixture();
  const seeded = seedWork(f.store);
  const tasks = new LongTaskService(f.store.orm, undefined, ['telegram', 'playground', 'discord']);

  const stopped = stopRemovedChats(
    f.store,
    tasks,
    () => 0,
    () => undefined,
    'discord',
    [BigInt(TEST_DISCORD_CHANNEL_ID)],
    f.configStore.current().config,
  );

  expect(stopped).toEqual({ invocations: 0, tasks: 0 });
  expect(bucketState(f.store, seeded.discord.queuedBucket)).toEqual({ state: 'queued', errorCode: null });
});

test('the same numeric id on two hosts names two different Chats', async () => {
  const f = await openConnectionFixture();
  const stamp = new Date().toISOString();
  // A Telegram Chat whose id equals a Discord channel's: only the host tells them apart.
  const value = BigInt(TEST_DISCORD_CHANNEL_ID);
  f.store.orm
    .insert(chats)
    .values([
      { id: 1n, hostKind: 'discord', hostChatId: value, canonicalChatId: value, type: 'group', updatedAt: stamp },
      { id: 2n, hostKind: 'telegram', hostChatId: value, canonicalChatId: value, type: 'group', updatedAt: stamp },
    ])
    .run();
  f.store.orm
    .insert(conversations)
    .values([
      { id: 11n, chatId: 1n, createdAt: stamp, updatedAt: stamp },
      { id: 22n, chatId: 2n, createdAt: stamp, updatedAt: stamp },
    ])
    .run();

  expect(conversationIdsForChats(f.store, 'discord', [value])).toEqual([11n]);
  expect(conversationIdsForChats(f.store, 'telegram', [value])).toEqual([22n]);
  expect(
    conversationIdsForChatRefs(f.store, [
      { host: 'discord', id: value },
      { host: 'telegram', id: value },
    ]).sort(),
  ).toEqual([11n, 22n]);
  // Only the removed host's Chat is stopped by a removal.
  expect(
    f.store.orm
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.chatId, 1n)))
      .all(),
  ).toEqual([{ id: 11n }]);
});

test('a group-memory switch on a Discord Chat is found and cuts over only that Chat', async () => {
  const f = await openConnectionFixture();
  seedWork(f.store);
  const previous = f.configStore.current().config;
  const next = structuredClone(previous);
  next.discord.chats[0]!.group_memory = { enabled: true };

  expect(toggledGroupMemoryChats(previous, next)).toEqual([
    { host: 'discord', chatId: BigInt(TEST_DISCORD_CHANNEL_ID), enabled: true },
  ]);

  const aborted: { ids: readonly bigint[]; reason: string }[] = [];
  const forgotten: bigint[] = [];
  const stopper: InvocationStopper = {
    abortInvocations: (ids, reason) => {
      aborted.push({ ids, reason });
      return ids.length;
    },
    fenceConversations: () => () => undefined,
    waitForInvocations: async () => true,
    settleInvocations: async () => undefined,
  };
  const cutover = await applyGroupMemoryToggles(f.store, stopper, (id) => void forgotten.push(id), previous, next);

  expect(cutover).toMatchObject({ chats: 1, conversations: 1, invocations: 1, settled: true });
  expect(aborted).toEqual([{ ids: [902n], reason: 'group_memory_toggled' }]);
  expect(forgotten).toEqual([900n]);
  // Switching it off again is a toggle too; leaving it alone is not.
  expect(toggledGroupMemoryChats(next, previous)).toHaveLength(1);
  expect(toggledGroupMemoryChats(next, next)).toEqual([]);
});
