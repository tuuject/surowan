/**
 * Per-chat Telegram command menus: one reconciliation pass over the latest
 * configuration, with durable scope state and best-effort cleanup of scopes
 * never recorded by this process.
 */
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  BOT_COMMANDS,
  type BotCommandRegistration,
  botCommandsFor,
  clearChatBotCommands,
  setChatBotCommands,
} from '../../../ingress/telegram-ingestion/commands.ts';
import type { ChatLanguage } from '../../../platform/chat-language.ts';
import { isChatLanguage, resolveChatLanguage } from '../../../platform/chat-language.ts';
import type { RawConfig } from '../../../platform/config/index.ts';
import { configuredChats, resolveChatConfig } from '../../../platform/config/index.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import { liveTelegramChatId } from '../../../store/chat-identity.ts';
import { appState } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { logEvent } from '../runtime/support.ts';
import type { RunningTelegram, TelegramCommandScopeState } from './connection-support.ts';
import { classifyTelegramDeliveryError } from './host-failures.ts';

const SCOPE_KEY_PREFIX = 'telegram_command_scopes:';
const SCOPE_REQUEST_TIMEOUT_MS = 30_000;

function scopeKey(botId: number): string {
  return `${SCOPE_KEY_PREFIX}${String(botId)}`;
}

/** Stable identity of one command list. */
export function commandMenuFingerprint(commands: readonly BotCommandRegistration[]): string {
  return createHash('sha256').update(JSON.stringify(commands)).digest('hex');
}

/** The menu one Chat shows: its language, its commands as that Chat opened them, and their identity. */
interface ChatMenu {
  readonly language: ChatLanguage;
  readonly commands: readonly BotCommandRegistration[];
  readonly fingerprint: string;
}

function parseScopeState(value: unknown): TelegramCommandScopeState | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (record.status === 'set' && isChatLanguage(record.language)) {
    return {
      status: 'set',
      language: record.language,
      fingerprint: typeof record.fingerprint === 'string' ? record.fingerprint : '',
    };
  }
  if (record.status === 'unknown') {
    return { status: 'unknown' };
  }
  if (record.status === 'delete-pending') {
    return { status: 'delete-pending' };
  }
  if (record.status === 'parked') {
    return { status: 'parked' };
  }
  return undefined;
}

/** Loads the persisted scope states for one Bot identity. */
export function loadTelegramCommandScopes(store: BusinessStore, botId: number): Map<number, TelegramCommandScopeState> {
  const row = store.orm
    .select({ value: appState.value })
    .from(appState)
    .where(eq(appState.key, scopeKey(botId)))
    .get();
  const scopes = new Map<number, TelegramCommandScopeState>();
  if (row === undefined) {
    return scopes;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return scopes;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return scopes;
  }
  for (const [rawId, rawState] of Object.entries(parsed as Record<string, unknown>)) {
    const chatId = Number(rawId);
    const state = parseScopeState(rawState);
    if (Number.isSafeInteger(chatId) && state !== undefined) {
      scopes.set(chatId, state);
    }
  }
  return scopes;
}

function persistTelegramCommandScopes(
  store: BusinessStore,
  botId: number,
  scopes: ReadonlyMap<number, TelegramCommandScopeState>,
  now: () => Date,
): void {
  const key = scopeKey(botId);
  if (scopes.size === 0) {
    store.orm.delete(appState).where(eq(appState.key, key)).run();
    return;
  }
  const entries: Record<string, TelegramCommandScopeState> = {};
  for (const [chatId, state] of [...scopes.entries()].sort(([left], [right]) => left - right)) {
    entries[String(chatId)] = state;
  }
  const updatedAt = now().toISOString();
  const value = JSON.stringify(entries);
  store.orm
    .insert(appState)
    .values({ key, value, updatedAt })
    .onConflictDoUpdate({ target: appState.key, set: { value, updatedAt } })
    .run();
}

function requestSignal(instance: RunningTelegram): AbortSignal {
  return AbortSignal.any([instance.commandAbort.signal, AbortSignal.timeout(SCOPE_REQUEST_TIMEOUT_MS)]);
}

export interface TelegramCommandScopeSyncOptions {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly instance: RunningTelegram;
  /** Initial cleanup: discover configured live IDs and retired aliases. */
  readonly initial: boolean;
  /** Migration cleanup: include current live IDs in the cleanup candidates. */
  readonly migration: boolean;
  /** Specific destination IDs reported by new migrations. */
  readonly migrationTargets?: ReadonlySet<number>;
  /** Untracked cleanup IDs shared across passes for this Bot identity. */
  readonly cleanupCandidates: Set<number>;
  readonly isCurrent: () => boolean;
  readonly now: () => Date;
  readonly redact: (error: unknown) => string;
}

export interface TelegramCommandScopeSyncResult {
  /** At least one persisted scope still needs a write or deletion retry. */
  readonly retry: boolean;
  /** Largest `retry_after` Telegram asked for during this pass. */
  readonly retryAfterMs?: number;
  /** The active instance stopped or was replaced during the pass. */
  readonly aborted: boolean;
}

type ScopeOperation =
  | { readonly kind: 'set'; readonly chatId: number; readonly menu: ChatMenu }
  | { readonly kind: 'delete'; readonly chatId: number; readonly tracked: boolean };

interface BuildPlanOptions {
  readonly store: BusinessStore;
  readonly config: RawConfig;
  readonly scopes: ReadonlyMap<number, TelegramCommandScopeState>;
  readonly cleanupCandidates: Set<number>;
  readonly initial: boolean;
  readonly migration: boolean;
  readonly migrationTargets: ReadonlySet<number>;
}

function buildPlan(options: BuildPlanOptions): readonly ScopeOperation[] {
  const { store, config, scopes, cleanupCandidates, initial, migration, migrationTargets } = options;
  const liveIds = new Set<number>();
  const retiredIds: number[] = [];
  for (const chat of configuredChats(config, 'telegram')) {
    const configuredId = chat.id;
    const liveId = Number(liveTelegramChatId(store, BigInt(configuredId)));
    liveIds.add(liveId);
    if (liveId !== configuredId) {
      retiredIds.push(configuredId);
    }
  }
  if (initial || migration) {
    if (initial || migrationTargets.size === 0) {
      for (const id of liveIds) {
        cleanupCandidates.add(id);
      }
    }
    for (const target of migrationTargets) {
      cleanupCandidates.add(Number(liveTelegramChatId(store, BigInt(target))));
    }
    if (initial) {
      for (const id of retiredIds) {
        cleanupCandidates.add(id);
      }
    }
  }

  const globalFingerprint = commandMenuFingerprint(BOT_COMMANDS);
  const desired = new Map<number, ChatMenu>();
  for (const liveId of liveIds) {
    const liveConfig = resolveChatConfig(config, store.orm, {
      hostKind: 'telegram',
      hostChatId: BigInt(liveId),
    });
    const language = resolveChatLanguage(liveConfig?.language);
    const commands = botCommandsFor(language, liveConfig);
    const fingerprint = commandMenuFingerprint(commands);
    if (fingerprint !== globalFingerprint) {
      desired.set(liveId, { language, commands, fingerprint });
    }
  }

  const desiredOps: ScopeOperation[] = [];
  for (const [chatId, menu] of desired) {
    const previous = scopes.get(chatId);
    if (
      previous?.status === 'set' &&
      previous.language === menu.language &&
      previous.fingerprint === menu.fingerprint
    ) {
      cleanupCandidates.delete(chatId);
      continue;
    }
    desiredOps.push({ kind: 'set', chatId, menu });
  }

  const pendingDeleteOps: ScopeOperation[] = [];
  const parkedDeleteOps: ScopeOperation[] = [];
  for (const [chatId, previous] of scopes) {
    if (desired.has(chatId)) {
      continue;
    }
    if (previous.status === 'parked' && !cleanupCandidates.has(chatId)) {
      continue;
    }
    const op: ScopeOperation = { kind: 'delete', chatId, tracked: true };
    if (previous.status === 'parked') {
      parkedDeleteOps.push(op);
    } else {
      pendingDeleteOps.push(op);
    }
  }

  const untrackedDeleteOps: ScopeOperation[] = [];
  for (const chatId of cleanupCandidates) {
    if (desired.has(chatId) || scopes.has(chatId)) {
      continue;
    }
    untrackedDeleteOps.push({ kind: 'delete', chatId, tracked: false });
  }

  // Parked scopes stay at the back so a known-bad cleanup cannot block
  // ordinary menu work on every pass.
  return [...desiredOps, ...pendingDeleteOps, ...untrackedDeleteOps, ...parkedDeleteOps];
}

/**
 * Reconciles the Telegram chat-scoped menus with the latest published config.
 * The caller serializes passes per Bot identity; this function itself stops
 * before any API call whose snapshot generation became obsolete and replans.
 */
export async function syncTelegramCommandScopes(
  options: TelegramCommandScopeSyncOptions,
): Promise<TelegramCommandScopeSyncResult> {
  const {
    store,
    configStore,
    instance,
    initial,
    migration,
    migrationTargets = new Set<number>(),
    cleanupCandidates,
    isCurrent,
    now,
    redact,
  } = options;
  const scopes = loadTelegramCommandScopes(store, instance.me.id);
  let retryAfterMs: number | undefined;
  const persist = (): void => persistTelegramCommandScopes(store, instance.me.id, scopes, now);
  const aborted = (): boolean => !isCurrent() || instance.commandAbort.signal.aborted;
  const noteFailure = (error: unknown): ReturnType<typeof classifyTelegramDeliveryError> => {
    const failure = classifyTelegramDeliveryError(error);
    if (failure.retryAfterSeconds !== undefined) {
      retryAfterMs = Math.max(retryAfterMs ?? 0, failure.retryAfterSeconds * 1_000);
    }
    return failure;
  };

  const execute = async (operation: ScopeOperation): Promise<'done' | 'aborted'> => {
    if (aborted()) {
      return 'aborted';
    }
    const signal = requestSignal(instance);
    if (operation.kind === 'set') {
      scopes.set(operation.chatId, { status: 'unknown' });
      persist();
      cleanupCandidates.delete(operation.chatId);
      try {
        await setChatBotCommands(instance.api, operation.chatId, operation.menu.commands, signal);
      } catch (error) {
        if (aborted()) {
          return 'aborted';
        }
        noteFailure(error);
        logEvent('telegram_command_scope_failed', {
          chat_id: String(operation.chatId),
          error: redact(error),
        });
        return 'done';
      }
      if (aborted()) {
        return 'aborted';
      }
      scopes.set(operation.chatId, {
        status: 'set',
        language: operation.menu.language,
        fingerprint: operation.menu.fingerprint,
      });
      persist();
      return 'done';
    }

    if (operation.tracked) {
      scopes.set(operation.chatId, { status: 'delete-pending' });
      persist();
      cleanupCandidates.delete(operation.chatId);
    }
    try {
      await clearChatBotCommands(instance.api, operation.chatId, signal);
    } catch (error) {
      if (aborted()) {
        return 'aborted';
      }
      const failure = noteFailure(error);
      cleanupCandidates.delete(operation.chatId);
      logEvent('telegram_command_scope_failed', {
        chat_id: String(operation.chatId),
        error: redact(error),
      });
      if (operation.tracked) {
        if (failure.reason === 'permanent') {
          scopes.set(operation.chatId, { status: 'parked' });
          persist();
        }
      } else if (failure.reason !== 'permanent') {
        // A transient failure for an untracked cleanup is retained so the
        // retry can finish; a definitive refusal is dropped without state.
        scopes.set(operation.chatId, { status: 'delete-pending' });
        persist();
      }
      return 'done';
    }
    if (aborted()) {
      return 'aborted';
    }
    cleanupCandidates.delete(operation.chatId);
    if (operation.tracked) {
      scopes.delete(operation.chatId);
      persist();
    }
    return 'done';
  };

  while (true) {
    if (aborted()) {
      return { retry: false, aborted: true };
    }
    const snapshot = configStore.current();
    const plan = buildPlan({
      store,
      config: snapshot.config,
      scopes,
      cleanupCandidates,
      initial,
      migration,
      migrationTargets,
    });
    let obsolete = false;
    for (const operation of plan) {
      if (aborted()) {
        return { retry: false, aborted: true };
      }
      if (configStore.current().generation !== snapshot.generation) {
        obsolete = true;
        break;
      }
      const outcome = await execute(operation);
      if (outcome === 'aborted') {
        return { retry: false, aborted: true };
      }
    }
    if (!obsolete && configStore.current().generation === snapshot.generation) {
      break;
    }
  }

  const retry = [...scopes.values()].some((state) => state.status === 'unknown' || state.status === 'delete-pending');
  return retry
    ? { retry: true, aborted: false, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) }
    : { retry: false, aborted: false };
}
