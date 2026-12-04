/**
 * Discord's wire, behind two seams narrower than the SDK.
 *
 * `DiscordTransport` is the REST side and `DiscordGateway` the event source.
 * Everything above this file speaks only these interfaces and plain values, so
 * a test substitutes both and nothing reaches the network, and the SDK can
 * change without touching the connection lifecycle. The one real
 * implementation (`createDiscordLink`) is the only code in the process that
 * constructs `@discordjs/rest` and `@discordjs/ws`.
 */

import { REST, type RESTOptions } from '@discordjs/rest';
import { type CreateWebSocketManagerOptions, WebSocketManager, WebSocketShardEvents } from '@discordjs/ws';
import { type APIUser, GatewayIntentBits, type GatewayDispatchPayload, Routes } from 'discord-api-types/v10';

/** The bot user a token belongs to. */
export interface DiscordCurrentUser {
  readonly id: string;
  readonly username: string;
}

/**
 * The REST operations the connection lifecycle uses. Sending, reading
 * messages and the other calls the host makes extend this interface where they
 * are first needed; the lifecycle itself needs only the token check.
 */
export interface DiscordTransport {
  /** The bot user of the token; the first request of every connection attempt. */
  getCurrentUser(signal: AbortSignal): Promise<DiscordCurrentUser>;
}

/** One thing the Gateway session reports. */
export type DiscordGatewayEvent =
  /** The session identified; carries what the platform says about the bot. */
  | { readonly kind: 'ready'; readonly user: DiscordCurrentUser; readonly applicationId: string }
  /** A dropped session was resumed without losing events. */
  | { readonly kind: 'resumed' }
  /** The socket closed. The SDK reconnects on its own unless the code is fatal. */
  | { readonly kind: 'closed'; readonly code: number }
  /** A session error; diagnostic only, the close code carries the meaning. */
  | { readonly kind: 'error'; readonly error: unknown }
  /** A dispatched platform event. */
  | { readonly kind: 'dispatch'; readonly payload: GatewayDispatchPayload };

/** The Gateway session of one token. */
export interface DiscordGateway {
  /** Registers the one listener. Called before `connect`, so no early event is lost. */
  subscribe(listener: (event: DiscordGatewayEvent) => void): void;
  /**
   * Opens the session and resolves once it is ready (or rejects when the
   * session cannot be opened at all). Abandoning a connect that never settles
   * is `destroy`'s job, not the signal's.
   */
  connect(): Promise<void>;
  /** Closes the session and stops every reconnect. Safe to call twice. */
  destroy(): Promise<void>;
}

/** The two halves of one bot connection. */
export interface DiscordLink {
  readonly transport: DiscordTransport;
  readonly gateway: DiscordGateway;
}

/** Builds the link for a token; tests substitute it so nothing reaches the network. */
export type DiscordLinkFactory = (token: string) => DiscordLink;

/**
 * What the bot subscribes to: its guilds, their messages and the text of those
 * messages. Message Content is a privileged intent: without it a message that
 * does not mention the bot arrives with an empty body.
 */
export const DISCORD_INTENTS =
  GatewayIntentBits.Guilds | GatewayIntentBits.GuildMessages | GatewayIntentBits.MessageContent;

/** Overrides for tests and local mirrors; production code passes none. */
export interface DiscordSdkOptions {
  readonly rest?: Partial<RESTOptions>;
  readonly createManager?: (options: CreateWebSocketManagerOptions) => WebSocketManager;
}

/**
 * The REST client of one token.
 *
 * Rate limits and failures surface as errors instead of being waited out or
 * retried inside the SDK: a message POST that failed with a 5xx may have
 * reached Discord, so repeating it behind the caller's back could send it
 * twice. The caller owns the retry policy and classifies the error it sees.
 */
export function createDiscordRest(token: string, options: Partial<RESTOptions> = {}): REST {
  return new REST({
    version: '10',
    retries: 0,
    rejectOnRateLimit: () => true,
    ...options,
  }).setToken(token);
}

function restTransport(rest: REST): DiscordTransport {
  return {
    getCurrentUser: async (signal) => {
      const user = (await rest.get(Routes.user('@me'), { signal })) as APIUser;
      return { id: user.id, username: user.username };
    },
  };
}

function sdkGateway(
  rest: REST,
  token: string,
  createManager: NonNullable<DiscordSdkOptions['createManager']>,
): DiscordGateway {
  let listener: ((event: DiscordGatewayEvent) => void) | undefined;
  let manager: WebSocketManager | undefined;
  const emit = (event: DiscordGatewayEvent): void => listener?.(event);
  return {
    subscribe: (next) => {
      listener = next;
    },
    connect: async () => {
      const created = createManager({ token, intents: DISCORD_INTENTS, rest });
      manager = created;
      created.on(WebSocketShardEvents.Ready, (data) =>
        emit({
          kind: 'ready',
          user: { id: data.user.id, username: data.user.username },
          applicationId: data.application.id,
        }),
      );
      created.on(WebSocketShardEvents.Resumed, () => emit({ kind: 'resumed' }));
      created.on(WebSocketShardEvents.Closed, (code) => emit({ kind: 'closed', code }));
      created.on(WebSocketShardEvents.Error, (error) => emit({ kind: 'error', error }));
      created.on(WebSocketShardEvents.SocketError, (error) => emit({ kind: 'error', error }));
      created.on(WebSocketShardEvents.Dispatch, (payload) => emit({ kind: 'dispatch', payload }));
      await created.connect();
    },
    destroy: async () => {
      const current = manager;
      manager = undefined;
      listener = undefined;
      await current?.destroy({ code: 1000, reason: 'closing' });
    },
  };
}

/** The real link: one REST client shared by the transport and the Gateway's session lookup. */
export function createDiscordLink(token: string, options: DiscordSdkOptions = {}): DiscordLink {
  const rest = createDiscordRest(token, options.rest);
  const createManager = options.createManager ?? ((managerOptions) => new WebSocketManager(managerOptions));
  return { transport: restTransport(rest), gateway: sdkGateway(rest, token, createManager) };
}
