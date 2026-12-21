/**
 * Vocabulary and small gates shared by the Telegram connection modules.
 *
 * Nothing here opens a connection: the readiness gate only says whether the
 * Scheduler may hand Telegram work to whatever instance currently exists.
 */

import type { Api, Bot, Context } from 'grammy';
import type { ChatLanguage } from '../../../platform/chat-language.ts';
import type { TelegramIngestion } from '../../../ingress/telegram-ingestion/index.ts';
import {
  type ImConnectionBot,
  ImConnectionReadiness,
  type ImConnectionRegistry,
  type ImConnectionState,
  sameConnectionState,
} from '../../../platform/im-connection.ts';
import { connectionStateOfSource } from '../../../platform/im-token.ts';
import { messageOf, waitFor } from '../runtime/support.ts';
import type { TelegramIdentity } from './instance.ts';
import type { TelegramPoller } from './connection-polling.ts';
import type { TelegramTokenSource } from './connection-token.ts';

/**
 * Whether Telegram work may start right now: the registry's answer for a live
 * connection plus the window in which an instance is being replaced.
 */
export class TelegramReadiness extends ImConnectionReadiness {
  constructor(connections: ImConnectionRegistry) {
    super(connections, 'telegram');
  }
}

/** One backlog pass for a live instance; `me` is the identity that will poll. */
export type TelegramCatchUpHook = (
  api: Api,
  ingestion: TelegramIngestion,
  signal: AbortSignal,
  me: TelegramIdentity,
) => Promise<void>;

/** What the runtime provides once it exists; the manager needs all three. */
export interface TelegramConnectionHooks {
  /** Handles one live update for the ingestion built from the current identity. */
  readonly onUpdate: (context: Context, ingestion: TelegramIngestion) => Promise<void> | void;
  /** Cold start only: drains the whole backlog before long polling begins. */
  readonly coldCatchUp?: TelegramCatchUpHook;
  /** Runtime starts: the bounded backlog pass before long polling begins. */
  readonly runtimeCatchUp?: TelegramCatchUpHook;
}

/** What is known about one Telegram chat-scoped command menu. */
export type TelegramCommandScopeState =
  | { readonly status: 'set'; readonly language: ChatLanguage }
  | { readonly status: 'unknown' }
  | { readonly status: 'delete-pending' };

/** One live Bot: everything a running connection owns. */
export interface RunningTelegram {
  readonly api: Api;
  readonly bot: Bot;
  readonly token: string;
  readonly me: TelegramIdentity;
  readonly ingestion: TelegramIngestion;
  readonly poller: TelegramPoller;
  readonly commandAbort: AbortController;
  readonly commandScopes: Map<number, TelegramCommandScopeState>;
  stopped: boolean;
  networkError: boolean;
}

/** The identity shape the registry and the panel show. */
export const identityOf = (me: TelegramIdentity): ImConnectionBot => ({
  id: String(me.id),
  username: me.username ?? null,
});

export { messageOf, waitFor };

/** The state a token source alone implies; a token means "try to connect". */
export const stateOfSource = (source: TelegramTokenSource, now: Date): ImConnectionState =>
  connectionStateOfSource(source, now);

export const sameState = sameConnectionState;
