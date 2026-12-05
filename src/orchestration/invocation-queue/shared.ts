import { eq, type SQL, sql } from 'drizzle-orm';
import { AGENT_PROMPT_VERSION } from '../../platform/agent-protocol.ts';
import type { ChatConfigEntry } from '../../platform/config/index.ts';
import type { BotIdentity } from '../../platform/im-host/cues.ts';
import type { PerHost } from '../../platform/per-host.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import { deliveryBlockReason } from '../../store/delivery-target.ts';
import { enqueueInvocation } from '../../store/invocation-enqueue.ts';
import { snapshotInvocation } from '../../store/invocation-snapshot.ts';
import type { LongTaskService } from '../../store/long-tasks/index.ts';
import type { ParticipationRegistry } from '../../store/participation.ts';
import { buckets } from '../../store/schema/index.ts';
import { activeSleepUntil } from '../../store/sleep.ts';
import type { BusinessStore } from '../../store/store.ts';
import { activeHosts, conversationsOfHosts, everyHostReady, type HostReadiness } from '../host-scope.ts';
import type { DecisionGate } from '../decision-gate/index.ts';
import type { BucketAttachmentTarget } from './index.ts';
import type { ProactiveReplyGate } from '../proactive-reply.ts';

/**
 * Live dependencies of `InvocationQueueService`. Each field is the same object
 * the service was constructed with, so the split modules read and mutate the
 * one canonical in-memory state through these references and never hold a copy.
 */
export interface InvocationQueueDeps {
  readonly bot: PerHost<BotIdentity> | undefined;
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly participation: ParticipationRegistry;
  readonly attachment: BucketAttachmentTarget | undefined;
  readonly tasks: LongTaskService;
  readonly proactive: ProactiveReplyGate | undefined;
  /** The Decisions entry gate; undefined when this process carries none. */
  readonly decisionGate: DecisionGate | undefined;
  /**
   * Hosts this process serves. Undefined means every host (a shared process).
   * Every query except crash recovery narrows this by `isHostReady`, so a host
   * whose connection is not usable keeps its work untouched.
   */
  readonly hosts: readonly HostKind[] | undefined;
  /** Whether one host may execute work at this moment. */
  readonly isHostReady: HostReadiness;
  /** The global sleep state belongs to hosts whose `sleep` trait is on; a process without one never reads or clears it. */
  readonly servesSleep: boolean;
  /** `RECOVERY_MAX_AGE_MS`, owned by the service module. */
  readonly recoveryMaxAgeMs: number;
  /** `STARTUP_CATCH_UP_STATE_KEY`, owned by the service module. */
  readonly startupCatchUpStateKey: string;
  /** `MINIMUM_DEFER_MS`, owned by the service module. */
  readonly minimumDeferMs: number;
  /**
   * `attachBucketToInvocation` from the service module, passed in rather than
   * imported so this module graph stays acyclic.
   */
  attachBucketToInvocation(
    store: BusinessStore,
    historyMessages: number,
    invocationId: bigint,
    bucketId: bigint,
    conversationId: bigint,
    host: HostKind,
    now: Date,
  ): void;
}

export interface ReceiptRow {
  readonly task_id: bigint;
  readonly conversation_id: bigint;
  readonly chat_id: bigint;
  /** Null for a Playground room, which has no Telegram identity. */
  readonly telegram_chat_id: bigint | null;
  readonly message_thread_id: bigint;
  readonly bypass_daily_budget: bigint;
  readonly host_kind: string;
}

/** `conversation_id`/`bucket_id` rows of this process's hosts that are ready now. */
export function servedConversations(deps: InvocationQueueDeps, column: SQL): SQL {
  return conversationsOfHosts(activeHosts(deps.hosts, deps.isHostReady), column);
}

/**
 * `conversation_id`/`bucket_id` rows of every host this process serves, ready
 * or not. Only crash recovery reads it: closing a dead process's work executes
 * nothing, and recovery runs once at Scheduler start, so a host that is still
 * connecting then must not keep the previous process's `running` rows (which
 * block their chat) or its stale queue forever.
 */
export function processConversations(deps: InvocationQueueDeps, column: SQL): SQL {
  return conversationsOfHosts(activeHosts(deps.hosts, everyHostReady), column);
}

/** `activeSleepUntil` for a process that serves a sleep-capable host; null otherwise, without touching the row. */
export function sleepUntilFor(deps: InvocationQueueDeps, now: Date): string | null {
  return deps.servesSleep ? activeSleepUntil(deps.store.orm, now) : null;
}

export function runningInvocationId(deps: InvocationQueueDeps, conversationId: bigint): bigint | undefined {
  return deps.store.orm
    .all<{ id: bigint }>(
      sql`SELECT id FROM invocations WHERE conversation_id = ${conversationId} AND state = 'running' ORDER BY id DESC LIMIT 1`,
    )
    .at(0)?.id;
}

export function enqueueBucketInvocation(
  deps: InvocationQueueDeps,
  bucketId: bigint,
  conversationId: bigint,
  host: HostKind,
  now: Date,
  includeHistory: boolean,
): bigint {
  const current = deps.configStore.current();
  const invocationId = enqueueInvocation(deps.store.orm, {
    bucketId,
    conversationId,
    configHash: current.hash,
    promptVersion: AGENT_PROMPT_VERSION,
    createdAt: now.toISOString(),
  });
  snapshotInvocation(
    deps.store,
    current.config.agent.history_messages,
    invocationId,
    bucketId,
    conversationId,
    host,
    includeHistory,
  );
  return invocationId;
}

/**
 * One probability decision for this aggregated bucket, after every gate that
 * could skip it has already run. A miss keeps the bucket's messages in the
 * database (and therefore in later history) but closes the bucket without an
 * Invocation, exactly like a participation-gated message.
 */
export function proactiveAllows(
  deps: InvocationQueueDeps,
  bucketId: bigint,
  chatId: bigint,
  hostKind: HostKind,
  hostChatId: bigint,
  chatType: string,
  conversationId: bigint,
  chat: Pick<ChatConfigEntry, 'proactive_reply' | 'decision_gate'>,
  now: Date,
): boolean {
  const proactive = deps.proactive;
  if (proactive === undefined) {
    return true;
  }
  // An enforcing gate already decides this batch's fate, so sampling it first
  // would only burn the pity counter for a batch the gate may drop.
  if (deps.decisionGate?.enforcesBatch(bucketId, hostKind, chat) === true) {
    return true;
  }
  const rule = deps.participation.ruleFor(deps.store.orm, { hostKind, hostChatId }, chatType);
  return proactive.decide({
    bucketId,
    chatId,
    hostKind,
    hostChatId,
    chatType,
    conversationId,
    chat,
    keywords: rule?.keywords ?? [],
    now,
  }).allowed;
}

export function markBucketSkipped(
  deps: Pick<InvocationQueueDeps, 'store'>,
  bucketId: bigint,
  now: Date,
  reason: string,
): void {
  const timestamp = now.toISOString();
  deps.store.orm
    .update(buckets)
    .set({ state: 'skipped_budget', errorCode: reason, finishedAt: timestamp, updatedAt: timestamp })
    .where(eq(buckets.id, bucketId))
    .run();
}

export function logSleepingSkip(
  chatId: bigint,
  bucketId: bigint,
  invocationId: bigint | null,
  sleepUntil: string,
): void {
  console.log(
    JSON.stringify({
      event: 'agent_session_skipped_sleeping',
      chat_id: chatId.toString(),
      bucket_id: bucketId.toString(),
      invocation_id: invocationId?.toString() ?? null,
      sleep_until: sleepUntil,
      at: new Date().toISOString(),
    }),
  );
}

export function receiptCancelReason(deps: InvocationQueueDeps, receipt: ReceiptRow): string | undefined {
  return deliveryBlockReason(deps.store.orm, deps.configStore.current().config, {
    conversationId: receipt.conversation_id,
    chatId: receipt.chat_id,
    hostKind: receipt.host_kind,
    hostChatId: receipt.telegram_chat_id,
    messageThreadId: receipt.message_thread_id,
  });
}
