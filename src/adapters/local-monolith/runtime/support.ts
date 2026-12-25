/**
 * Pieces the composition root shares with its startup phases: the event log,
 * the constants every phase reports against and conversation lookup.
 */
import { and, eq } from 'drizzle-orm';
import type { McpManager } from '../../../capabilities/mcp/index.ts';
import type { ImageBridge } from '../../../image/bridge/index.ts';
import type { ImageService } from '../../../image/service.ts';
import type { AdminServer } from '../../../ingress/admin/index.ts';
import type { SleepingService } from '../../../context/group-memory/sleeping.ts';
import type { BucketScheduler } from '../../../orchestration/scheduler/index.ts';
import {
  parseHostKind,
  toChatId,
  toConversationId,
  type HostKind,
  type ImConversationRef,
} from '../../../platform/im-host/identity.ts';
import type { ImHost } from '../../../platform/im-host/index.ts';
import { hostExecutionProfile, policyScopeChatId } from '../../../platform/host-profile.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import type { LoadedPlugins } from '../../../plugins/plugin.ts';
import { chats, conversations } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import type { LoadedConfig } from '../config/index.ts';
import type { ServeLock, SqliteStore } from '../database.ts';
import type { DiscordConnectionManager } from '../discord/index.ts';
import type { TelegramHost } from '../telegram/host.ts';
import type { TelegramConnectionManager } from '../telegram/index.ts';
import type { WarningService } from '../../../store/warnings.ts';
import type { RetentionCleanup } from './retention.ts';

export const ALLOWED_UPDATES = ['message', 'edited_message', 'my_chat_member'] as const;

/**
 * Exit code of a panel-requested restart. `EX_TEMPFAIL` marks an intentional
 * stop that a supervisor should bring back, and stays distinguishable from a
 * crash in logs and container restart policies.
 */
export const RESTART_EXIT_CODE = 75;

/** The synthetic bot identity a room shows when no Telegram bot exists. */
export const PLAYGROUND_BOT_DISPLAY_NAME = 'Playground Bot';

/**
 * Handles the startup phases publish for the shutdown path: every field is the
 * live object, written by the phase that built it and read by the cleanup.
 */
export interface ServeState {
  lock?: ServeLock | undefined;
  stopWatcher?: (() => void) | undefined;
  store?: SqliteStore | undefined;
  imageService?: ImageService | undefined;
  imageBridge?: ImageBridge | undefined;
  telegramConnection?: TelegramConnectionManager | undefined;
  discordConnection?: DiscordConnectionManager | undefined;
  scheduler?: BucketScheduler | undefined;
  sleeping?: SleepingService | undefined;
  mcp?: McpManager | undefined;
  plugins?: LoadedPlugins | undefined;
  host?: TelegramHost | undefined;
  roomHost?: ImHost | undefined;
  discordHost?: ImHost | undefined;
  admin?: AdminServer | undefined;
  warnings?: WarningService | undefined;
  /** The periodic online-retention sweep; stopped before the store closes. */
  retention?: RetentionCleanup | undefined;
}

/** What `serve` itself owns and every phase reads: config, secrets and the stop path. */
export interface ServeContext {
  readonly loaded: LoadedConfig;
  readonly secrets: SecretStore;
  readonly takeover: boolean;
  readonly replayShutdown: AbortController;
  readonly idle: Promise<void>;
  readonly state: ServeState;
  readonly shutdown: () => void;
  readonly requestRestart: () => void;
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/**
 * Stops the IM connections together. Each manager owns its own shutdown (its
 * own waits and ordering); this only decides that they do not queue behind one
 * another — Telegram's polling stop can wait for two budgets in a row, and
 * Discord's Gateway close has no reason to start after them — and that a stop
 * which reports a failure is logged (redacted) instead of ending the cleanup
 * that follows: the scheduler drain and the store close still have to run.
 */
export async function stopServeConnections(
  state: Pick<ServeState, 'telegramConnection' | 'discordConnection'>,
  secrets: SecretStore,
): Promise<void> {
  const connections = [
    { host: 'telegram', stopped: state.telegramConnection?.shutdown() },
    { host: 'discord', stopped: state.discordConnection?.shutdown() },
  ] as const;
  const results = await Promise.allSettled(connections.map(({ stopped }) => stopped));
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      logEvent('shutdown_connection_failed', {
        host: connections[index]?.host ?? 'unknown',
        error: secrets.redact(messageOf(result.reason)),
      });
    }
  });
}

/** A wait that ends early on abort and never keeps the process alive on its own. */
export const waitFor = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    signal?.addEventListener('abort', finish, { once: true });
  });

export function logEvent(event: string, fields: Readonly<Record<string, string | number | boolean | null>> = {}): void {
  console.log(JSON.stringify({ event, ...fields, at: new Date().toISOString() }));
}

/**
 * Resolves the conversation a delivery or activity call targets.
 *
 * The runtime never invents a chat route: the chat kind that decides the
 * conversation policy and the conversation row itself both come from storage,
 * so a group and a private chat with the same id cannot be confused, and a
 * delivery always lands on a conversation the server already knows about.
 */
export function resolveConversation(
  store: BusinessStore,
  target: {
    readonly hostKind: HostKind;
    readonly hostChatId: bigint | null;
    readonly internalChatId: bigint;
    readonly threadId: bigint;
    readonly conversationId?: bigint;
  },
): ImConversationRef {
  const orm = store.orm;
  // The conversation row decides the host when the caller has one: the same
  // numeric value can be a Telegram chat id and a room's internal chat id, and
  // only the row knows which. Ingestion's mention target carries no
  // conversation id, so that path resolves a Telegram chat by its wire id.
  if (target.conversationId !== undefined && target.conversationId !== 0n) {
    const row = orm
      .select({
        id: conversations.id,
        chatId: conversations.chatId,
        threadId: conversations.messageThreadId,
        hostKind: chats.hostKind,
        type: chats.type,
        telegramChatId: chats.hostChatId,
      })
      .from(conversations)
      .innerJoin(chats, eq(chats.id, conversations.chatId))
      .where(eq(conversations.id, target.conversationId))
      .get();
    if (row !== undefined) {
      const hostKind = parseHostKind(row.hostKind);
      return {
        host: hostKind,
        id: toConversationId(row.id),
        // A stored row is a real chat: a config host without its native id is
        // a data bug, so policyScopeChatId throws rather than substituting the
        // internal row id.
        chatId: toChatId(
          policyScopeChatId(hostKind, { hostChatId: row.telegramChatId, chatId: row.chatId }).toString(),
        ),
        topicId: row.threadId === 0n ? null : row.threadId,
        scope: row.type === 'private' ? 'private' : 'group',
      };
    }
  }
  const chat =
    target.hostChatId === null
      ? undefined
      : orm
          .select({ id: chats.id, type: chats.type })
          .from(chats)
          .where(and(eq(chats.hostKind, target.hostKind), eq(chats.hostChatId, target.hostChatId)))
          .get();
  const conversation =
    chat === undefined
      ? undefined
      : orm
          .select({ id: conversations.id })
          .from(conversations)
          .where(and(eq(conversations.chatId, chat.id), eq(conversations.messageThreadId, target.threadId)))
          .get();
  // No stored row: a room is addressed by its internal id; a config host by
  // its native id. The one target that reaches here without a native id is a
  // synthetic preview (doctor, scene), which never touches a transport — its
  // ref gets the explicit non-delivery id '0', never the internal row id.
  const wireId =
    hostExecutionProfile(target.hostKind).chatSource === 'room' ? target.internalChatId : (target.hostChatId ?? 0n);
  return {
    host: target.hostKind,
    id: toConversationId(conversation?.id ?? 0n),
    chatId: toChatId(wireId.toString()),
    topicId: target.threadId === 0n ? null : target.threadId,
    scope: chat?.type === 'private' ? 'private' : 'group',
  };
}
