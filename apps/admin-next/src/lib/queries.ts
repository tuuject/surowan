import { infiniteQueryOptions, type Query, queryOptions } from '@tanstack/react-query';
import { listApiKeys, listBotAdmins, listOauthGrants } from './api/admin.ts';
import { listAlarms } from './api/alarms.ts';
import { getSession, listPasskeys } from './api/auth.ts';
import { getChats } from './api/chats.ts';
import { getConfigStatus, getDeveloperSettings, getHarnessSettings } from './api/config.ts';
import { getConversationContext, listConversationContexts } from './api/contexts.ts';
import type { ListFilters, Page } from './api/core.ts';
import { ApiError } from './api/core.ts';
import { type CostRange, getCostSummary, listCosts } from './api/costs.ts';
import { getDecisionGate } from './api/decision-gate.ts';
import type { DictionaryScope } from './api/dictionary.ts';
import { getDictionarySettings, listDictionary, listDictionaryChats } from './api/dictionary.ts';
import { getGroupMemoryProgress, listGroupMemories, listGroupMemoryRuns } from './api/group-memories.ts';
import { getInvocation, listInvocations } from './api/invocations.ts';
import { getKeychain } from './api/keychain.ts';
import { getMcpServers } from './api/mcp-servers.ts';
import { listMemories, listMemoryChats } from './api/memories.ts';
import { getMessage, listMessages } from './api/messages.ts';
import {
  getPlaygroundInvocation,
  getPlaygroundRelease,
  getPlaygroundRoom,
  listPlaygroundInvocations,
  listPlaygroundMessages,
  listPlaygroundRooms,
} from './api/playground.ts';
import type { PromptScopeRef } from './api/prompts.ts';
import { getPromptDiff, getPromptDocument, getPromptVersions } from './api/prompts.ts';
import { getProviderPresets, getProviders } from './api/providers.ts';
import { listRecurringAlarms } from './api/recurring-alarms.ts';
import { listStickerSets, listStickers } from './api/stickers.ts';
import { getOverview } from './api/usage.ts';
import { getVersion } from './api/version.ts';
import { listWarnings } from './api/warnings.ts';
import { fetchDiscordConnection, fetchTelegramConnection } from './connection-query.ts';
import type { ChatHost, ChatRef } from './host.ts';

export const PAGE_SIZE = 25;
/** How often an open list asks whether rows arrived after its snapshot. */
export const LIST_POLL_MS = 15_000;

/**
 * Which rows a list page shows. Opening a list takes a snapshot on the server
 * (the response names it in `as_of`); every later page and poll of that
 * snapshot sends the token back, so arrivals never shift its pages. A new
 * `snapshot` id always starts from a fresh request, never from a cached one.
 */
export interface SnapshotPosition {
  readonly snapshot: number;
  /** The token of the snapshot's first response; `null` until it arrives. */
  readonly asOf: string | null;
  readonly page: number;
}

export const sessionQuery = queryOptions({
  queryKey: ['session'],
  queryFn: getSession,
  staleTime: 0,
});

export const overviewQuery = queryOptions({
  queryKey: ['overview'],
  queryFn: getOverview,
});

/** The running build cannot change without a process restart, so one fetch is enough. */
export const versionQuery = queryOptions({
  queryKey: ['version'],
  queryFn: getVersion,
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * The dashboard slice: standing warnings plus the latest five unread events.
 * The background refetch is suspended by TanStack Query while the tab is
 * hidden; pages also refetch explicitly when they become visible again.
 */
export const warningsSummaryQuery = queryOptions({
  queryKey: ['warnings', 'summary'],
  queryFn: () => listWarnings({ limit: 5, unread: true }),
  refetchInterval: 10_000,
});

/**
 * The connection state lives in the running process, so a page that stays open
 * has to poll for transitions; the settings page also invalidates it after a
 * write. File-derived fields (`revision`, `token_configured`) follow the same
 * cadence, which is enough for a panel.
 */
export const telegramQuery = queryOptions({
  queryKey: ['telegram'],
  queryFn: fetchTelegramConnection,
  refetchInterval: 10_000,
});

/** Same cadence and same reasons as `telegramQuery`; a deployment without a reloader answers 503. */
export const discordQuery = queryOptions({
  queryKey: ['discord'],
  queryFn: fetchDiscordConnection,
  refetchInterval: 10_000,
});

export const keychainQuery = queryOptions({
  queryKey: ['keychain'],
  queryFn: getKeychain,
});

export function warningsQuery(position: SnapshotPosition) {
  return queryOptions({
    queryKey: ['warnings', 'list', position.snapshot, position.page],
    queryFn: () => listWarnings({ limit: PAGE_SIZE, ...snapshotWindow(position) }),
    placeholderData: withinSnapshot(position.snapshot),
    refetchInterval: LIST_POLL_MS,
  });
}

/**
 * Synchronization and indexing run in the background after a set is added, so
 * the list polls quickly while any configured set is still catching up and
 * slowly otherwise, to pick up changes made from the CLI or the file.
 */
export const stickerSetsQuery = queryOptions({
  queryKey: ['sticker-sets'],
  queryFn: listStickerSets,
  refetchInterval: (query) =>
    (query.state.data?.items ?? []).some(
      (set) =>
        set.configured && (set.sync_state === 'pending' || set.sync_state === 'running' || set.pending_count > 0),
    )
      ? 3_000
      : 15_000,
});

/**
 * Keeps the previous page on screen only while moving inside one snapshot.
 * New filters or a new snapshot show the loading state instead: rows read
 * under other conditions must not pass for the answer being fetched.
 */
function withinSnapshot<T>(snapshot: number) {
  return (previous: T | undefined, previousQuery: Query<T, Error, T, readonly unknown[]> | undefined): T | undefined =>
    previousQuery?.queryKey[2] === snapshot ? previous : undefined;
}

/** The page's window inside its snapshot; no `as_of` asks for a new snapshot. */
function snapshotWindow(position: SnapshotPosition): { readonly offset: number; readonly as_of?: string } {
  return {
    offset: (position.page - 1) * PAGE_SIZE,
    ...(position.asOf === null ? {} : { as_of: position.asOf }),
  };
}

/**
 * One page of a snapshot listing. The key names the snapshot by its id rather
 * than by `as_of`: the token only exists after the snapshot's first response,
 * and pinning it must not turn that response into a second request. Polling
 * refreshes the page's rows and `new_count` without leaving the snapshot.
 */
function snapshotList<T>(
  key: string,
  list: (filters: ListFilters) => Promise<Page<T>>,
  filters: ListFilters,
  position: SnapshotPosition,
  options: { readonly poll?: number | false; readonly refetchOnReconnect?: boolean } = {},
) {
  return queryOptions({
    queryKey: [key, filters, position.snapshot, position.page],
    queryFn: () => list({ ...filters, limit: PAGE_SIZE, ...snapshotWindow(position) }),
    placeholderData: withinSnapshot(position.snapshot),
    refetchInterval: options.poll ?? LIST_POLL_MS,
    ...(options.refetchOnReconnect === undefined ? {} : { refetchOnReconnect: options.refetchOnReconnect }),
  });
}

/**
 * `poll: false` hands every automatic refresh to the page's live channel: with
 * Auto refresh on the stream drives the refetches, with it off the list stays
 * still until the reader asks, which is what the switch promises. That channel
 * polls at its own slower interval while a broken stream is reconnecting, and
 * it is also what refetches after a reconnect — the query itself must not, or
 * "off" would refresh as soon as the network comes back.
 */
export function invocationsQuery(
  filters: ListFilters,
  position: SnapshotPosition,
  options: { readonly poll?: boolean } = {},
) {
  return snapshotList('invocations', listInvocations, filters, position, {
    poll: options.poll === false ? false : LIST_POLL_MS,
    refetchOnReconnect: false,
  });
}

/** The ledger only grows; the list polls for arrivals like the other audit lists. */
export function costsQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('costs', listCosts, filters, position);
}

/** Recent spend for the chart; refetched with the list's poll so a running bucket keeps up. */
export function costSummaryQuery(range: CostRange, timezone: string) {
  return queryOptions({
    queryKey: ['costs', 'summary', range, timezone],
    queryFn: () => getCostSummary(range, timezone),
    refetchInterval: LIST_POLL_MS,
  });
}

export function messagesQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('messages', listMessages, filters, position);
}

export function stickersQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('stickers', listStickers, filters, position);
}

export function memoriesQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('memories', listMemories, filters, position);
}

export function groupMemoriesQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('group-memories', listGroupMemories, filters, position);
}

/** Consolidation progress per Chat; polled like a list so a stalled lane shows up without a reload. */
export const groupMemoryProgressQuery = queryOptions({
  queryKey: ['group-memory-progress'],
  queryFn: getGroupMemoryProgress,
  refetchInterval: LIST_POLL_MS,
});

export function groupMemoryRunsQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('group-memory-runs', listGroupMemoryRuns, filters, position);
}

export function alarmsQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('alarms', listAlarms, filters, position);
}

export function recurringAlarmsQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('recurring-alarms', listRecurringAlarms, filters, position);
}

export function conversationContextsQuery(filters: ListFilters, position: SnapshotPosition) {
  return snapshotList('contexts', listConversationContexts, filters, position);
}

export function conversationContextQuery(conversationId: string) {
  return queryOptions({
    queryKey: ['context', conversationId],
    queryFn: () => getConversationContext(conversationId),
  });
}

/** The chats of one host (Telegram unless named) the Memo Pad and the list filters offer. */
export function memoryChatsQuery(host: ChatHost = 'telegram') {
  return queryOptions({
    queryKey: ['memory-chats', host],
    queryFn: () => listMemoryChats(host),
  });
}

export const apiKeysQuery = queryOptions({
  queryKey: ['api-keys'],
  queryFn: listApiKeys,
  staleTime: 0,
});

export const oauthGrantsQuery = queryOptions({
  queryKey: ['oauth-grants'],
  queryFn: listOauthGrants,
  staleTime: 0,
});

export const passkeysQuery = queryOptions({
  queryKey: ['passkeys'],
  queryFn: listPasskeys,
  staleTime: 0,
});

/** Every host's whitelist starts with this key, so one invalidation refreshes them all. */
export const ADMINS_KEY = ['admins'] as const;

export function adminsQuery(host: ChatHost) {
  return queryOptions({
    queryKey: [...ADMINS_KEY, host],
    queryFn: () => listBotAdmins(host),
  });
}

/** Every host's chat view starts with this key, so one invalidation refreshes them all. */
export const CHATS_KEY = ['chats'] as const;

export function chatsQuery(host: ChatHost = 'telegram') {
  return queryOptions({
    queryKey: [...CHATS_KEY, host],
    queryFn: () => getChats(host),
    staleTime: 0,
  });
}

export const mcpServersQuery = queryOptions({
  queryKey: ['mcp-servers'],
  queryFn: getMcpServers,
  // The page writes and reads the same resource, so a cached view goes stale on
  // every write; the mutations invalidate it explicitly. Live server state and
  // discovery results move in the background, so the view also polls.
  staleTime: 0,
  refetchInterval: LIST_POLL_MS,
});

export const providersQuery = queryOptions({
  queryKey: ['providers'],
  queryFn: getProviders,
  // The page writes and reads the same resource, so a cached view goes stale on
  // every write; the mutations invalidate it explicitly.
  staleTime: 0,
});

export const providerPresetsQuery = queryOptions({
  queryKey: ['provider-presets'],
  queryFn: getProviderPresets,
});

export const configStatusQuery = queryOptions({
  queryKey: ['config-status'],
  queryFn: getConfigStatus,
});

export const developerQuery = queryOptions({
  queryKey: ['developer'],
  queryFn: getDeveloperSettings,
  staleTime: 0,
});

export const harnessQuery = queryOptions({
  queryKey: ['harness'],
  queryFn: getHarnessSettings,
  staleTime: 0,
});

/** The entry gate page and the Chats dialog read the global section from here. */
export const decisionGateQuery = queryOptions({
  queryKey: ['decision-gate'],
  queryFn: getDecisionGate,
  staleTime: 0,
});

/**
 * Prompt reads and writes share one resource, so the page invalidates both
 * queries after a write: the file view drives the editor, the versions view
 * drives history and the applied-version status.
 */
export function promptDocumentQuery(reference: PromptScopeRef) {
  return queryOptions({
    queryKey: ['prompt-document', reference.scope, reference.scope === 'group' ? reference.chat : null],
    queryFn: () => getPromptDocument(reference),
    staleTime: 0,
  });
}

export function promptVersionsQuery(reference: PromptScopeRef) {
  return queryOptions({
    queryKey: ['prompt-versions', reference.scope, reference.scope === 'group' ? reference.chat : null],
    queryFn: () => getPromptVersions(reference),
    staleTime: 0,
  });
}

export function promptDiffQuery(from: string, to: string) {
  return queryOptions({
    queryKey: ['prompt-diff', from, to],
    queryFn: () => getPromptDiff(from, to),
    retry: false,
  });
}

/** The live channel owns automatic refresh while Auto refresh is on (and means "off" when it is off). */
export function invocationQuery(id: string) {
  return queryOptions({
    queryKey: ['invocation', id],
    queryFn: () => getInvocation(id),
    refetchOnReconnect: false,
  });
}

// ---------------------------------------------------------------------------
// Dictionary
// ---------------------------------------------------------------------------

/** `global` scope has no chat; a group scope always names its chat: the host and that host's id. */
export interface DictionaryQueryScope {
  readonly scope: DictionaryScope;
  readonly chat: ChatRef | null;
}

/**
 * The dictionary list is a whole-scope read (entries + conflicts), not a
 * snapshot page: conflicts are computed over the entire effective
 * dictionary, so pagination would make them meaningless.
 */
export function dictionaryQuery(target: DictionaryQueryScope, search: string) {
  return queryOptions({
    queryKey: ['dictionary', target.scope, target.chat?.host ?? null, target.chat?.chat ?? null, search],
    queryFn: () => listDictionary({ scope: target.scope, chat: target.chat, search }),
    // The previous rows stay up while a search retypes, never across dictionaries: edit, delete,
    // toggle and merge act on whatever is listed, under the scope the page now names.
    placeholderData: (previous, previousQuery) => {
      const key = previousQuery?.queryKey;
      const same =
        key !== undefined &&
        key[1] === target.scope &&
        key[2] === (target.chat?.host ?? null) &&
        key[3] === (target.chat?.chat ?? null);
      return same ? previous : undefined;
    },
  });
}

export function dictionarySettingsQuery(chat: ChatRef | null) {
  return queryOptions({
    queryKey: ['dictionary-settings', chat?.host ?? null, chat?.chat ?? null],
    queryFn: () => getDictionarySettings(chat),
    staleTime: 0,
  });
}

export const dictionaryChatsQuery = queryOptions({
  queryKey: ['dictionary-chats'],
  queryFn: listDictionaryChats,
});

export function messageQuery(id: string) {
  return queryOptions({
    queryKey: ['message', id],
    queryFn: () => getMessage(id),
  });
}

// ---------------------------------------------------------------------------
// Playground rooms
// ---------------------------------------------------------------------------

export const playgroundRoomsQuery = queryOptions({
  queryKey: ['playground-rooms'],
  queryFn: listPlaygroundRooms,
});

export function playgroundRoomQuery(roomId: string) {
  return queryOptions({
    queryKey: ['playground-room', roomId],
    queryFn: () => getPlaygroundRoom(roomId),
    enabled: roomId.length > 0,
    // The status half of the page polls here; messages have their own query.
    refetchInterval: 2_000,
  });
}

export function playgroundMessagesQuery(roomId: string) {
  return infiniteQueryOptions({
    queryKey: ['playground-messages', roomId],
    queryFn: ({ pageParam }) =>
      listPlaygroundMessages(roomId, {
        ...(pageParam === undefined ? {} : { before: pageParam }),
        limit: PLAYGROUND_PAGE_SIZE,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.has_more ? (last.items.at(-1)?.seq ?? undefined) : undefined),
    enabled: roomId.length > 0,
    // Bot output lands after the Release that caused it, without touching
    // anything the page invalidates, so the timeline polls like the status.
    refetchInterval: 2_000,
  });
}

export function playgroundInvocationsQuery(roomId: string, limit: number, offset: number) {
  return queryOptions({
    queryKey: ['playground-invocations', roomId, limit, offset],
    queryFn: () => listPlaygroundInvocations(roomId, limit, offset),
    enabled: roomId.length > 0,
    refetchInterval: 2_000,
  });
}

export function playgroundInvocationQuery(roomId: string, invocationId: string) {
  return queryOptions({
    queryKey: ['playground-invocation', roomId, invocationId],
    queryFn: () => getPlaygroundInvocation(roomId, invocationId),
    enabled: roomId.length > 0 && invocationId.length > 0,
    // Keep retrying a transient failure; only a completed run or a 404 (the run
    // is not in this room) is final.
    refetchInterval: (query) => {
      const state = query.state.data?.invocation.state;
      if (state === 'queued' || state === 'running') {
        return 2_000;
      }
      if (state !== undefined) {
        return false;
      }
      const error = query.state.error;
      return error instanceof ApiError && error.status === 404 ? false : 2_000;
    },
  });
}

export function playgroundReleaseQuery(roomId: string, releaseId: string) {
  return queryOptions({
    queryKey: ['playground-release', roomId, releaseId],
    queryFn: () => getPlaygroundRelease(roomId, releaseId),
    enabled: roomId.length > 0 && releaseId.length > 0,
    // An open Release follows its attempts until none of them can change.
    refetchInterval: (query) =>
      query.state.data?.attempts.some((attempt) => attempt.state === 'queued' || attempt.state === 'running') === true
        ? 2_000
        : false,
  });
}

/** Timeline pages of 50: a room's history is short and its polling is cheap. */
export const PLAYGROUND_PAGE_SIZE = 50;
