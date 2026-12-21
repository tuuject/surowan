/**
 * Per-chat Telegram command menus: reconciliation, failure tracking and the
 * durable record that lets a scope be cleaned up after a reconnect or restart.
 */
import { eq } from 'drizzle-orm';
import type { ChatLanguage } from '../../../platform/chat-language.ts';
import { DEFAULT_CHAT_LANGUAGE, isChatLanguage, resolveChatLanguage } from '../../../platform/chat-language.ts';
import { configuredChats } from '../../../platform/config/index.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import { clearChatBotCommands, setChatBotCommands } from '../../../ingress/telegram-ingestion/commands.ts';
import { liveTelegramChatId } from '../../../store/chat-identity.ts';
import { appState } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { logEvent } from '../runtime/support.ts';
import type { RunningTelegram, TelegramCommandScopeState } from './connection-support.ts';

const SCOPE_KEY_PREFIX = 'telegram_command_scopes:';
const SCOPE_REQUEST_TIMEOUT_MS = 30_000;

function scopeKey(botId: number): string {
  return `${SCOPE_KEY_PREFIX}${String(botId)}`;
}

function parseScopeState(value: unknown): TelegramCommandScopeState | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (record.status === 'set' && isChatLanguage(record.language)) {
    return { status: 'set', language: record.language };
  }
  if (record.status === 'unknown') {
    return { status: 'unknown' };
  }
  if (record.status === 'delete-pending') {
    return { status: 'delete-pending' };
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
  readonly initial: boolean;
  readonly isCurrent: () => boolean;
  readonly now: () => Date;
  readonly redact: (error: unknown) => string;
}

/**
 * Reconciles the Telegram chat-scoped menus with the latest published config.
 * Runs inside the connector's serialized queue, so the persisted state it
 * loads cannot be overtaken by an older reconciliation from the same Bot.
 */
export async function syncTelegramCommandScopes(options: TelegramCommandScopeSyncOptions): Promise<void> {
  const { store, configStore, instance, initial, isCurrent, now, redact } = options;
  if (!isCurrent()) {
    return;
  }
  const scopes = instance.commandScopes;
  scopes.clear();
  for (const [chatId, state] of loadTelegramCommandScopes(store, instance.me.id)) {
    scopes.set(chatId, state);
  }

  const config = configStore.current().config;
  const desired = new Map<number, ChatLanguage>();
  const candidates = new Set<number>(scopes.keys());
  for (const chat of configuredChats(config, 'telegram')) {
    const configuredId = chat.id;
    const liveId = Number(liveTelegramChatId(store, BigInt(configuredId)));
    const language = resolveChatLanguage(chat.language);
    if (language !== DEFAULT_CHAT_LANGUAGE) {
      desired.set(liveId, language);
    }
    if (initial) {
      // The first reconciliation after connect also cleans scopes that were
      // never recorded here, including the live ID of a migrated chat and the
      // retired configured ID.
      candidates.add(liveId);
      if (liveId !== configuredId) {
        candidates.add(configuredId);
      }
    }
  }
  for (const chatId of desired.keys()) {
    candidates.add(chatId);
  }

  for (const chatId of candidates) {
    if (!isCurrent()) {
      return;
    }
    const next = desired.get(chatId);
    const previous = scopes.get(chatId);
    if (next === undefined) {
      if (previous === undefined && !initial) {
        continue;
      }
      // Keep the deletion pending until Telegram confirms success, including
      // across restarts and transient transport failures.
      scopes.set(chatId, { status: 'delete-pending' });
      persistTelegramCommandScopes(store, instance.me.id, scopes, now);
      try {
        await clearChatBotCommands(instance.api, chatId, requestSignal(instance));
      } catch (error) {
        if (!isCurrent()) {
          return;
        }
        logEvent('telegram_command_scope_failed', {
          chat_id: String(chatId),
          error: redact(error),
        });
        continue;
      }
      if (!isCurrent()) {
        return;
      }
      scopes.delete(chatId);
      persistTelegramCommandScopes(store, instance.me.id, scopes, now);
      continue;
    }

    if (previous?.status === 'set' && previous.language === next) {
      continue;
    }
    // A timed-out or failed write may still have reached Telegram, so keep the
    // scope marked unknown until a later reconciliation confirms a write.
    scopes.set(chatId, { status: 'unknown' });
    persistTelegramCommandScopes(store, instance.me.id, scopes, now);
    try {
      await setChatBotCommands(instance.api, chatId, next, requestSignal(instance));
    } catch (error) {
      if (!isCurrent()) {
        return;
      }
      logEvent('telegram_command_scope_failed', {
        chat_id: String(chatId),
        error: redact(error),
      });
      continue;
    }
    if (!isCurrent()) {
      return;
    }
    scopes.set(chatId, { status: 'set', language: next });
    persistTelegramCommandScopes(store, instance.me.id, scopes, now);
  }
}
