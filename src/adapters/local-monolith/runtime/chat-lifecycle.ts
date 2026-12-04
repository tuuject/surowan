import { and, eq, inArray } from 'drizzle-orm';
import { ConversationContextStore } from '../../../context/store/index.ts';
import { configuredChats, resolveChatConfig } from '../../../platform/config/index.ts';
import type { RawConfig } from '../../../platform/config/index.ts';
import { hostsWhere } from '../../../platform/host-profile.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { telegramChatIdentity } from '../../../store/chat-identity.ts';
import type { LongTaskService } from '../../../store/long-tasks/index.ts';
import { buckets, chats, conversations, invocations, taskReceipts } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { logEvent } from './support.ts';

/** The hosts whose Chats are a configured allowlist: the ones a configuration edit can add Chats to or remove them from. */
export const configuredChatHosts = (): readonly HostKind[] => hostsWhere((profile) => profile.chatSource === 'config');

/**
 * Chat ids of one host that the published configuration no longer contains. The
 * file may remove several at once; the stored rows stay untouched here. Ids are
 * only unique inside their host, so every list is per host.
 */
export function removedChatIds(host: HostKind, previous: RawConfig, next: RawConfig): bigint[] {
  const nextIds = new Set(configuredChats(next, host).map((chat) => String(chat.id)));
  return configuredChats(previous, host)
    .filter((chat) => !nextIds.has(String(chat.id)))
    .map((chat) => BigInt(chat.id));
}

/** Chat ids of one host that appeared in the published configuration. */
export function addedChatIds(host: HostKind, previous: RawConfig, next: RawConfig): bigint[] {
  const previousIds = new Set(configuredChats(previous, host).map((chat) => String(chat.id)));
  return configuredChats(next, host)
    .filter((chat) => !previousIds.has(String(chat.id)))
    .map((chat) => BigInt(chat.id));
}

/** A Chat whose group-memory switch changed between two published configurations. */
export interface GroupMemoryToggle {
  readonly host: HostKind;
  readonly chatId: bigint;
  readonly enabled: boolean;
}

/** Chats present in both configurations whose `group_memory.enabled` changed, in every host. */
export function toggledGroupMemoryChats(previous: RawConfig, next: RawConfig): GroupMemoryToggle[] {
  return configuredChatHosts().flatMap((host) => {
    const before = new Map(
      configuredChats(previous, host).map((chat) => [String(chat.id), chat.group_memory?.enabled === true]),
    );
    return configuredChats(next, host)
      .filter(
        (chat) => before.has(String(chat.id)) && before.get(String(chat.id)) !== (chat.group_memory?.enabled === true),
      )
      .map((chat) => ({ host, chatId: BigInt(chat.id), enabled: chat.group_memory?.enabled === true }));
  });
}

/** The scheduler surface a group-memory toggle needs; tests pass a stub. */
export interface InvocationStopper {
  abortInvocations(ids: readonly bigint[], reason: string): number;
  fenceConversations(ids: readonly bigint[]): () => void;
  waitForInvocations(ids: readonly bigint[], timeoutMilliseconds?: number): Promise<boolean>;
  settleInvocations(ids: readonly bigint[]): Promise<void>;
}

export interface GroupMemoryCutover {
  readonly chats: number;
  readonly conversations: number;
  readonly invocations: number;
  /** Contexts rebuilt before this call returned; 0 while `settled` is false. */
  readonly rebuilt: number;
  /** False: a handler outlived the wait, and the rebuild runs in `completion`. */
  readonly settled: boolean;
  /** Resolves with the rebuilt count once the cutover has really finished. */
  readonly completion: Promise<number>;
}

/** How long a toggle waits in-line before handing the rebuild to `completion`. */
const CUTOVER_WAIT_MILLISECONDS = 30_000;

/**
 * Enforces a group-memory switch change: abort every running Invocation of the
 * Chat, drop its cached Agents, then rebuild every Conversation Context from
 * scratch. The config is published before this runs, so queued work starts with
 * the new tool set once the cutover ends.
 *
 * The Conversations are fenced first, so no queued run can start between the
 * abort and the rebuild. A Context is only rewritten after every handler that
 * held it has settled: a live handler keeps its own header and sequence
 * counters, and resetting under it would fork the canonical history. When a
 * handler outlives the in-line wait the fence stays up and the rebuild finishes
 * in `completion` instead of racing the stale writer.
 */
export async function applyGroupMemoryToggles(
  store: BusinessStore,
  stopper: InvocationStopper | undefined,
  forgetConversation: (conversationId: bigint) => void,
  previous: RawConfig,
  next: RawConfig,
  options: { readonly now?: Date; readonly waitMilliseconds?: number } = {},
): Promise<GroupMemoryCutover> {
  const toggles = toggledGroupMemoryChats(previous, next);
  const conversationIds = conversationIdsForChatRefs(
    store,
    toggles.map((toggle) => ({ host: toggle.host, id: toggle.chatId })),
  );
  const reset = (): number => {
    for (const conversationId of conversationIds) {
      forgetConversation(conversationId);
    }
    return new ConversationContextStore(store).rebuildForConversations(conversationIds, options.now ?? new Date());
  };
  const finished = (invocationCount: number, rebuilt: number): GroupMemoryCutover => ({
    chats: toggles.length,
    conversations: conversationIds.length,
    invocations: invocationCount,
    rebuilt,
    settled: true,
    completion: Promise.resolve(rebuilt),
  });
  if (conversationIds.length === 0) {
    return finished(0, 0);
  }
  if (stopper === undefined) {
    // Without a scheduler this process runs no Invocation that could hold a Context.
    return finished(0, reset());
  }
  const release = stopper.fenceConversations(conversationIds);
  let handedOff = false;
  try {
    const running = store.orm
      .select({ id: invocations.id })
      .from(invocations)
      .where(and(inArray(invocations.conversationId, conversationIds), eq(invocations.state, 'running')))
      .all()
      .map((row) => row.id);
    const stopped = running.length === 0 ? 0 : stopper.abortInvocations(running, 'group_memory_toggled');
    const settled =
      running.length === 0 ||
      (await stopper.waitForInvocations(running, options.waitMilliseconds ?? CUTOVER_WAIT_MILLISECONDS));
    if (settled) {
      return finished(stopped, reset());
    }
    handedOff = true;
    const completion = stopper.settleInvocations(running).then(reset).finally(release);
    // The caller observes the outcome through `completion`; this guard only
    // keeps a rejection from becoming unhandled before it attaches.
    completion.catch(() => undefined);
    return {
      chats: toggles.length,
      conversations: conversationIds.length,
      invocations: stopped,
      rebuilt: 0,
      settled: false,
      completion,
    };
  } finally {
    if (!handedOff) {
      release();
    }
  }
}

export interface GroupMemoryPublishDependencies {
  readonly store: BusinessStore;
  readonly stopper: InvocationStopper | undefined;
  readonly forgetConversation: (conversationId: bigint) => void;
  /** The sleeping worker's lane reconcile for the published configuration. */
  readonly reconcileLanes: (config: RawConfig) => void;
  readonly redactError: (error: unknown) => string;
}

/**
 * The group-memory side of one configuration publish.
 *
 * A switch change aborts every running Invocation of the Chat and rebuilds its
 * Conversations. It must complete before the apply returns, so the panel's next
 * read and the next run both see the new capability set with a clean Context.
 * `cutover` is false when that failed; the caller keeps its previous baseline so
 * the next apply retries, finishes its remaining steps and then rethrows
 * `failure`.
 *
 * The sleeping lanes are reconciled before the cutover can await handlers:
 * switching group memory on starts its live lane after the newest message stored
 * now, and waiting for the next sleeping tick would let that boundary drift past
 * messages sent after the switch. A reconcile failure keeps publication pending
 * so a retry can finish activation using the worker's original boundary.
 */
export async function publishGroupMemory(
  dependencies: GroupMemoryPublishDependencies,
  previous: RawConfig,
  next: RawConfig,
): Promise<{ readonly cutover: boolean; readonly failure: unknown }> {
  let failure: unknown;
  try {
    dependencies.reconcileLanes(next);
  } catch (error) {
    failure = error;
    logEvent('group_memory_reconcile_failed', { error: dependencies.redactError(error) });
  }
  try {
    const groupMemory = await applyGroupMemoryToggles(
      dependencies.store,
      dependencies.stopper,
      dependencies.forgetConversation,
      previous,
      next,
    );
    if (groupMemory.chats > 0) {
      logEvent('group_memory_toggled', {
        chats: String(groupMemory.chats),
        conversations: String(groupMemory.conversations),
        stopped_invocations: groupMemory.invocations,
        rebuilt_contexts: groupMemory.rebuilt,
        settled: groupMemory.settled,
      });
    }
    if (!groupMemory.settled) {
      // The Conversations stay fenced until their stale handlers settle; the
      // rebuild then finishes here instead of racing those writers.
      void groupMemory.completion.then(
        (rebuilt) => logEvent('group_memory_cutover_completed', { rebuilt_contexts: rebuilt }),
        (error: unknown) => logEvent('group_memory_cutover_failed', { error: dependencies.redactError(error) }),
      );
    }
  } catch (error) {
    failure ??= error;
    logEvent('group_memory_cutover_failed', { error: dependencies.redactError(error) });
  }
  return { cutover: failure === undefined, failure };
}

/**
 * The Conversations of one host's Chats, given the ids the configuration names.
 * Telegram follows its migration aliases (a supergroup keeps one configured id
 * across a migration); an id of any other host is exactly the stored channel.
 * `unauthorizedIn` keeps only Chats that configuration no longer allows.
 */
export function conversationIdsForChats(
  store: BusinessStore,
  host: HostKind,
  chatIds: readonly bigint[],
  unauthorizedIn?: RawConfig,
): bigint[] {
  if (chatIds.length === 0) {
    return [];
  }
  const aliased = host === 'telegram' ? telegramChatIdentity(store, chatIds) : [...chatIds];
  const runtimeIds = aliased.filter(
    (id) =>
      unauthorizedIn === undefined ||
      resolveChatConfig(unauthorizedIn, store.orm, { hostKind: host, hostChatId: id }) === undefined,
  );
  if (runtimeIds.length === 0) {
    return [];
  }
  const chatRows = store.orm
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.hostKind, host), inArray(chats.hostChatId, runtimeIds)))
    .all();
  if (chatRows.length === 0) {
    return [];
  }
  return store.orm
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      inArray(
        conversations.chatId,
        chatRows.map((row) => row.id),
      ),
    )
    .all()
    .map((row) => row.id);
}

/** A configured Chat as one host names it. */
export interface ChatRef {
  readonly host: HostKind;
  readonly id: bigint;
}

/** `conversationIdsForChats` over Chats of several hosts at once. */
export function conversationIdsForChatRefs(store: BusinessStore, refs: readonly ChatRef[]): bigint[] {
  const byHost = new Map<HostKind, bigint[]>();
  for (const ref of refs) {
    byHost.set(ref.host, [...(byHost.get(ref.host) ?? []), ref.id]);
  }
  return [...byHost].flatMap(([host, ids]) => conversationIdsForChats(store, host, ids));
}

/** What one configuration publish did about the Chats of one host. */
export interface PublishedChatChanges {
  readonly host: HostKind;
  readonly removed: readonly bigint[];
  /** What stopping the removed Chats cancelled; zero when none was removed. */
  readonly stopped: { readonly invocations: number; readonly tasks: number };
  readonly added: readonly bigint[];
}

/**
 * The Chat side of one configuration publish, for every host whose Chats come
 * from the configuration. A configured id is only unique inside its own host, so
 * each host's removals and additions are computed and acted on separately:
 * removing a Discord channel never touches a Telegram Chat (or a room) that
 * happens to share its number. Hosts with no change are not reported.
 */
export function publishChatChanges(
  store: BusinessStore,
  tasks: LongTaskService,
  abortInvocations: (ids: readonly bigint[], reason: string) => number,
  forgetConversation: (conversationId: bigint) => void,
  previous: RawConfig,
  next: RawConfig,
): PublishedChatChanges[] {
  const changes: PublishedChatChanges[] = [];
  for (const host of configuredChatHosts()) {
    const removed = removedChatIds(host, previous, next);
    const added = addedChatIds(host, previous, next);
    if (removed.length === 0 && added.length === 0) {
      continue;
    }
    const stopped = stopRemovedChats(store, tasks, abortInvocations, forgetConversation, host, removed, next);
    changes.push({ host, removed, stopped, added });
  }
  return changes;
}

/**
 * Stops everything a Chat still owns after it left the published configuration.
 * Safe to run again for the same configuration: whatever it stopped is already
 * closed, so a retried publication stops nothing twice.
 * The stored history, Memo Pad and blobs are deliberately left in place: only an
 * explicit Admin deletion removes them.
 */
export function stopRemovedChats(
  store: BusinessStore,
  tasks: LongTaskService,
  abortInvocations: (ids: readonly bigint[], reason: string) => number,
  forgetConversation: (conversationId: bigint) => void,
  host: HostKind,
  chatIds: readonly bigint[],
  nextConfig: RawConfig,
): { readonly invocations: number; readonly tasks: number } {
  if (chatIds.length === 0) {
    return { invocations: 0, tasks: 0 };
  }
  const conversationIds = conversationIdsForChats(store, host, chatIds, nextConfig);
  if (conversationIds.length === 0) {
    return { invocations: 0, tasks: 0 };
  }
  const running = store.orm
    .select({ id: invocations.id })
    .from(invocations)
    .where(and(inArray(invocations.conversationId, conversationIds), eq(invocations.state, 'running')))
    .all()
    .map((row) => row.id);
  const now = new Date().toISOString();
  store.orm.transaction(() => {
    store.orm
      .update(taskReceipts)
      .set({ state: 'suppressed', cancelReason: 'chat_removed', cancelledAt: now, updatedAt: now })
      .where(
        and(
          eq(taskReceipts.state, 'claimed'),
          inArray(
            taskReceipts.invocationId,
            store.orm
              .select({ id: invocations.id })
              .from(invocations)
              .where(and(inArray(invocations.conversationId, conversationIds), eq(invocations.state, 'queued'))),
          ),
        ),
      )
      .run();
    store.orm
      .update(invocations)
      .set({ state: 'aborted', completionReason: 'chat_removed', finishedAt: now })
      .where(and(inArray(invocations.conversationId, conversationIds), eq(invocations.state, 'queued')))
      .run();
    store.orm
      .update(buckets)
      .set({ state: 'aborted', errorCode: 'chat_removed', finishedAt: now, updatedAt: now })
      .where(and(inArray(buckets.conversationId, conversationIds), inArray(buckets.state, ['collecting', 'queued'])))
      .run();
  });
  for (const conversationId of conversationIds) {
    forgetConversation(conversationId);
  }
  new ConversationContextStore(store).requestMemoRefreshForConversations(conversationIds);
  return {
    invocations: abortInvocations(running, 'chat_removed'),
    tasks: tasks.cancelForConversations(conversationIds),
  };
}
