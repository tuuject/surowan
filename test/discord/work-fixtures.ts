/**
 * Stored Discord work for the stop-pass tests: one of every state a stop has to
 * handle, a control group on the other hosts, and readers for the rows a stop
 * writes. Everything is written through the schema the runtime uses.
 */
import { eq } from 'drizzle-orm';
import type { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import {
  buckets,
  chats,
  conversations,
  invocationBuckets,
  invocations,
  longTasks,
  taskReceipts,
} from '../../src/store/schema/index.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';

export interface SeededWork {
  /** Discord work a stop must invalidate. */
  readonly discord: {
    readonly collectingBucket: bigint;
    readonly queuedBucket: bigint;
    readonly queuedInvocation: bigint;
    /** A batch attached to the running invocation but not injected yet. */
    readonly attachedBucket: bigint;
    readonly runningInvocation: bigint;
    readonly queuedReceiptTask: bigint;
    readonly runningReceiptTask: bigint;
  };
  /** The same shapes on another host: a stop of Discord must leave every one untouched. */
  readonly telegram: {
    readonly collectingBucket: bigint;
    readonly queuedInvocation: bigint;
    readonly receiptTask: bigint;
  };
  readonly playground: {
    readonly collectingBucket: bigint;
    readonly queuedInvocation: bigint;
    readonly receiptTask: bigint;
  };
}

/**
 * Seeds one of every Discord work state a stop must handle, plus Telegram and
 * Playground batches as the control group. Timestamps come from the current
 * clock so no row becomes "too old" or "still valid" by accident later.
 */
export function seedWork(store: SqliteStore): SeededWork {
  const stamp = new Date().toISOString();
  store.orm
    .insert(chats)
    .values([
      {
        id: 900n,
        hostKind: 'discord',
        hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID),
        canonicalChatId: BigInt(TEST_DISCORD_CHANNEL_ID),
        type: 'group',
        updatedAt: stamp,
      },
      {
        id: 910n,
        hostKind: 'telegram',
        hostChatId: 123456789n,
        canonicalChatId: 123456789n,
        type: 'private',
        updatedAt: stamp,
      },
      { id: 800n, hostKind: 'playground', type: 'group', updatedAt: stamp },
    ])
    .run();
  store.orm
    .insert(conversations)
    .values([
      { id: 900n, chatId: 900n, createdAt: stamp, updatedAt: stamp },
      { id: 910n, chatId: 910n, createdAt: stamp, updatedAt: stamp },
      { id: 800n, chatId: 800n, createdAt: stamp, updatedAt: stamp },
    ])
    .run();
  const bucket = (id: bigint, conversationId: bigint, state: string) => ({
    id,
    conversationId,
    state,
    kind: 'realtime',
    firstReceivedAt: stamp,
    deadlineAt: stamp,
    ...(state === 'queued' ? { queuedAt: stamp } : {}),
    createdAt: stamp,
    updatedAt: stamp,
  });
  store.orm
    .insert(buckets)
    .values([
      bucket(900n, 900n, 'collecting'),
      bucket(901n, 900n, 'queued'),
      bucket(902n, 900n, 'running'),
      bucket(903n, 900n, 'running'),
      bucket(910n, 910n, 'collecting'),
      bucket(911n, 910n, 'queued'),
      bucket(800n, 800n, 'collecting'),
    ])
    .run();
  const invocation = (id: bigint, bucketId: bigint, conversationId: bigint, state: string) => ({
    id,
    bucketId,
    conversationId,
    state,
    configHash: 'fixture',
    promptVersion: 1n,
    ...(state === 'running' ? { startedAt: stamp } : {}),
    createdAt: stamp,
  });
  store.orm
    .insert(invocations)
    .values([
      invocation(901n, 901n, 900n, 'queued'),
      invocation(902n, 902n, 900n, 'running'),
      invocation(911n, 911n, 910n, 'queued'),
      invocation(800n, 800n, 800n, 'queued'),
    ])
    .run();
  store.orm
    .insert(invocationBuckets)
    .values([
      { invocationId: 902n, bucketId: 902n, attachedAt: stamp },
      { invocationId: 902n, bucketId: 903n, attachedAt: stamp },
      { invocationId: 800n, bucketId: 800n, attachedAt: stamp },
    ])
    .run();
  const task = (id: bigint, conversationId: bigint, summary: string) => ({
    id,
    pluginId: 'alarm',
    conversationId,
    payloadJson: JSON.stringify({ summary }),
    state: 'completed' as const,
    scheduledAt: stamp,
    timerResultJson: JSON.stringify({ summary }),
    deliveryJson: '{"bypassDailyBudget":false}',
    createdAt: stamp,
    updatedAt: stamp,
  });
  store.orm
    .insert(longTasks)
    .values([
      task(901n, 900n, 'queued reminder'),
      task(902n, 900n, 'running reminder'),
      task(911n, 910n, 'telegram reminder'),
      task(800n, 800n, 'room reminder'),
    ])
    .run();
  const receipt = (taskId: bigint, invocationId: bigint, bucketId: bigint, summary: string) => ({
    taskId,
    status: 'completed' as const,
    resultJson: JSON.stringify({ summary }),
    state: 'claimed' as const,
    createdAt: stamp,
    updatedAt: stamp,
    claimedAt: stamp,
    invocationId,
    bucketId,
  });
  store.orm
    .insert(taskReceipts)
    .values([
      receipt(901n, 901n, 901n, 'queued reminder'),
      receipt(902n, 902n, 902n, 'running reminder'),
      receipt(911n, 911n, 911n, 'telegram reminder'),
      receipt(800n, 800n, 800n, 'room reminder'),
    ])
    .run();
  return {
    discord: {
      collectingBucket: 900n,
      queuedBucket: 901n,
      queuedInvocation: 901n,
      attachedBucket: 903n,
      runningInvocation: 902n,
      queuedReceiptTask: 901n,
      runningReceiptTask: 902n,
    },
    telegram: { collectingBucket: 910n, queuedInvocation: 911n, receiptTask: 911n },
    playground: { collectingBucket: 800n, queuedInvocation: 800n, receiptTask: 800n },
  };
}

export const bucketState = (store: SqliteStore, id: bigint) =>
  store.orm
    .select({ state: buckets.state, errorCode: buckets.errorCode })
    .from(buckets)
    .where(eq(buckets.id, id))
    .get();

export const invocationState = (store: SqliteStore, id: bigint) =>
  store.orm
    .select({ state: invocations.state, completionReason: invocations.completionReason })
    .from(invocations)
    .where(eq(invocations.id, id))
    .get();

export const receiptState = (store: SqliteStore, taskId: bigint) =>
  store.orm
    .select({
      state: taskReceipts.state,
      invocationId: taskReceipts.invocationId,
      bucketId: taskReceipts.bucketId,
      claimedAt: taskReceipts.claimedAt,
      handledAt: taskReceipts.handledAt,
      cancelReason: taskReceipts.cancelReason,
    })
    .from(taskReceipts)
    .where(eq(taskReceipts.taskId, taskId))
    .get();
