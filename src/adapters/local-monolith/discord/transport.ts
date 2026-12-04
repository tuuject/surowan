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
import {
  type CreateWebSocketManagerOptions,
  SimpleShardingStrategy,
  WebSocketManager,
  type WebSocketShard,
  WebSocketShardEvents,
} from '@discordjs/ws';
import { type GatewayDispatchPayload, GatewayIntentBits, Routes } from 'discord-api-types/v10';
import { DiscordPayloadError, parseCreatedMessage, parseCurrentUser, parseReady } from './payloads.ts';

/** The bot user a token belongs to. */
export interface DiscordCurrentUser {
  readonly id: string;
  readonly username: string;
}

/**
 * Which mentions Discord may resolve in a message.
 *
 * `parse` is typed as the empty list on purpose: a request can never ask
 * Discord to resolve every user, role or `@everyone` in the body, whatever the
 * text says. Only the listed user ids and (for a reply) the replied-to author
 * are ever pinged.
 */
export interface DiscordAllowedMentions {
  readonly parse: readonly [];
  readonly users?: readonly string[];
  readonly replied_user?: boolean;
}

/** The reply reference of a message. */
export interface DiscordMessageReference {
  readonly message_id: string;
  /** A reply to a message that no longer exists is still sent, as a plain message. */
  readonly fail_if_not_exists: false;
}

/** The body of one message creation; `allowed_mentions` is required so none can leave without it. */
export interface DiscordCreateMessage {
  readonly content: string;
  readonly allowed_mentions: DiscordAllowedMentions;
  readonly message_reference?: DiscordMessageReference;
}

/** One option of a slash command; every command option here is an optional string. */
export interface DiscordCommandOption {
  /** 3: a string. */
  readonly type: 3;
  readonly name: string;
  readonly description: string;
  readonly required: false;
}

/** One slash command as it is registered with Discord. */
export interface DiscordCommandDefinition {
  readonly name: string;
  readonly description: string;
  /** 1: a chat-input (slash) command. */
  readonly type: 1;
  /** Usable inside a server (0) and nowhere else: never in a direct message. */
  readonly contexts: readonly [0];
  /** Installed on a server (0), not on a user account. */
  readonly integration_types: readonly [0];
  readonly options?: readonly DiscordCommandOption[];
}

/** Discord's ephemeral message flag: the response is visible to the caller only. */
export const DISCORD_EPHEMERAL = 64;

/**
 * The mention lock of everything the bot says in answer to a command: it
 * resolves no user, role or `@everyone` and pings nobody. Unlike a message to
 * the channel (`DiscordAllowedMentions`) it has no field for an explicit user or
 * a replied-to author, so no command reply can be typed into one.
 */
export interface DiscordCommandMentions {
  readonly parse: readonly [];
}

/** The first answer to an interaction. */
export type DiscordInteractionCallback =
  /** Answer with a message now. */
  | {
      readonly type: 4;
      readonly data: {
        readonly content: string;
        /** {@link DISCORD_EPHEMERAL} when only the caller may see the response. */
        readonly flags?: typeof DISCORD_EPHEMERAL;
        readonly allowed_mentions: DiscordCommandMentions;
      };
    }
  /** Acknowledge now and answer by editing later; the visibility chosen here is final. */
  | { readonly type: 5; readonly data?: { readonly flags: typeof DISCORD_EPHEMERAL } };

/** The final answer of a deferred interaction. */
export interface DiscordInteractionEdit {
  readonly content: string;
  readonly allowed_mentions: DiscordCommandMentions;
}

/** A message sent after the first answer; only ever a private one here. */
export interface DiscordInteractionFollowup {
  readonly content: string;
  readonly flags: typeof DISCORD_EPHEMERAL;
  readonly allowed_mentions: DiscordCommandMentions;
}

/** What Discord reports about a message it accepted. */
export interface DiscordCreatedMessage {
  readonly id: string;
  /** ISO 8601 time the message was created. */
  readonly timestamp: string;
}

/**
 * The REST operations the process uses. Every call takes the abort signal of
 * the work it belongs to, so a stopped run cannot leave a request behind.
 */
export interface DiscordTransport {
  /** The bot user of the token; the first request of every connection attempt. */
  getCurrentUser(signal: AbortSignal): Promise<DiscordCurrentUser>;
  /** Publishes one message into a channel. */
  createMessage(
    channelId: string,
    message: DiscordCreateMessage,
    signal: AbortSignal | undefined,
  ): Promise<DiscordCreatedMessage>;
  /** Shows the typing indicator in a channel for about ten seconds. */
  sendTyping(channelId: string, signal: AbortSignal): Promise<void>;
  /**
   * Replaces the application's whole global command list. Idempotent: the same
   * list can be registered on every connection.
   */
  registerCommands(
    applicationId: string,
    commands: readonly DiscordCommandDefinition[],
    signal: AbortSignal,
  ): Promise<void>;
  /**
   * The first and only callback of an interaction. Discord refuses a second one
   * for the same interaction with "already acknowledged", which is how a
   * redelivered interaction is told apart from a new one.
   */
  respondToInteraction(
    interactionId: string,
    interactionToken: string,
    callback: DiscordInteractionCallback,
    signal: AbortSignal | undefined,
  ): Promise<void>;
  /** Writes the final response of a deferred interaction (valid for 15 minutes). */
  editInteractionResponse(
    applicationId: string,
    interactionToken: string,
    edit: DiscordInteractionEdit,
    signal: AbortSignal | undefined,
  ): Promise<void>;
  /**
   * Deletes the response of an interaction. A deferred response's visibility
   * cannot be changed, so a public one that turned out to need a private answer
   * is removed instead.
   */
  deleteInteractionResponse(
    applicationId: string,
    interactionToken: string,
    signal: AbortSignal | undefined,
  ): Promise<void>;
  /**
   * Sends a new, private message in answer to an interaction. Right after a
   * deferred response this is *not* a new message: Discord treats it as an edit
   * of the deferred one and ignores the private flag, so it is only used once
   * that response has been deleted.
   */
  createInteractionFollowup(
    applicationId: string,
    interactionToken: string,
    followup: DiscordInteractionFollowup,
    signal: AbortSignal | undefined,
  ): Promise<void>;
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
      // A 200 that is not an account is not proof the token works.
      const user = parseCurrentUser(await rest.get(Routes.user('@me'), { signal }));
      return { id: user.id, username: user.username };
    },
    createMessage: async (channelId, message, signal) => {
      // The message may well exist when its answer cannot be read; the caller
      // reports that as an unknown outcome, never as a failure that is safe to repeat.
      return parseCreatedMessage(
        await rest.post(Routes.channelMessages(channelId), {
          body: message,
          ...(signal === undefined ? {} : { signal }),
        }),
      );
    },
    sendTyping: async (channelId, signal) => {
      await rest.post(Routes.channelTyping(channelId), { signal });
    },
    registerCommands: async (applicationId, commands, signal) => {
      await rest.put(Routes.applicationCommands(applicationId), { body: commands, signal });
    },
    // The interaction endpoints are authorized by the interaction token in the
    // URL, not by the bot token.
    respondToInteraction: async (interactionId, interactionToken, callback, signal) => {
      await rest.post(Routes.interactionCallback(interactionId, interactionToken), {
        body: callback,
        auth: false,
        ...(signal === undefined ? {} : { signal }),
      });
    },
    editInteractionResponse: async (applicationId, interactionToken, edit, signal) => {
      await rest.patch(Routes.webhookMessage(applicationId, interactionToken, '@original'), {
        body: edit,
        auth: false,
        ...(signal === undefined ? {} : { signal }),
      });
    },
    deleteInteractionResponse: async (applicationId, interactionToken, signal) => {
      await rest.delete(Routes.webhookMessage(applicationId, interactionToken, '@original'), {
        auth: false,
        ...(signal === undefined ? {} : { signal }),
      });
    },
    createInteractionFollowup: async (applicationId, interactionToken, followup, signal) => {
      await rest.post(Routes.webhook(applicationId, interactionToken), {
        body: followup,
        auth: false,
        ...(signal === undefined ? {} : { signal }),
      });
    },
  };
}

/**
 * The SDK's own sharding strategy with a terminal operation.
 *
 * The stock strategy cannot be stopped for good: `connect()` is not cancellable
 * while it asks Discord for the Gateway address and spawns shards when the
 * answer comes back, and a shard that lost its socket waits 500 ms and then dials
 * again, a wait a `destroy()` skips because the shard looks idle. Both open a
 * socket after the application gave the session up. `seal()` makes the strategy
 * refuse to spawn or connect from then on and takes `internalConnect` away from
 * every shard it ever created, so no pending recovery can dial.
 */
class SealableShardingStrategy extends SimpleShardingStrategy {
  readonly #spawned = new Set<WebSocketShard>();
  #sealed = false;

  override async spawn(shardIds: number[]): Promise<void> {
    if (this.#sealed) {
      return;
    }
    await super.spawn(shardIds);
    // The strategy keeps its shards private; it is the only place that creates them.
    const held: unknown = Reflect.get(this, 'shards');
    if (held instanceof Map) {
      for (const shard of held.values() as IterableIterator<WebSocketShard>) {
        this.#spawned.add(shard);
      }
    }
  }

  override async connect(): Promise<void> {
    if (this.#sealed) {
      return;
    }
    await super.connect();
  }

  seal(): void {
    this.#sealed = true;
    for (const shard of this.#spawned) {
      Reflect.defineProperty(shard, 'internalConnect', { value: async (): Promise<void> => undefined });
    }
  }
}

function sdkGateway(
  rest: REST,
  token: string,
  createManager: NonNullable<DiscordSdkOptions['createManager']>,
): DiscordGateway {
  let listener: ((event: DiscordGatewayEvent) => void) | undefined;
  let manager: WebSocketManager | undefined;
  let strategy: SealableShardingStrategy | undefined;
  /** Set by `destroy` and never cleared: a destroyed session is never reopened. */
  let disposed = false;
  let retiring: Promise<void> | undefined;
  /** The error of a READY event this client could not read; fails the `connect` it answers. */
  let unreadableReady: DiscordPayloadError | undefined;
  /**
   * Destroys the SDK manager for good. The manager is kept until this has run,
   * and runs again whenever something of a disposed session shows up late (its
   * `connect()` settling, an event), so a socket the SDK opened behind the first
   * destroy is closed too. Concurrent calls share one destroy.
   */
  const retire = (target: WebSocketManager): Promise<void> => {
    strategy?.seal();
    if (retiring === undefined) {
      const run: Promise<void> = Promise.resolve()
        .then(() => target.destroy({ code: 1000, reason: 'closing' }))
        .finally(() => {
          if (retiring === run) {
            retiring = undefined;
          }
        });
      retiring = run;
    }
    return retiring;
  };
  /** The first, caller-requested destroy; asking again waits for the same one. */
  let destroying: Promise<void> | undefined;
  return {
    subscribe: (next) => {
      listener = next;
    },
    connect: async () => {
      if (disposed) {
        throw new Error('the Gateway session was closed before it opened');
      }
      // One shard on purpose. Discord recommends more only for very large bots, and
      // the connector treats the first READY and the next RESUMED as "the session
      // is back": with several shards one healthy shard would publish recovery for
      // all of them. A bot that outgrows one shard gets close code 4011 from
      // Discord, which stops the session as a configuration error.
      const created = createManager({
        token,
        intents: DISCORD_INTENTS,
        rest,
        shardCount: 1,
        buildStrategy: (owner) => {
          strategy = new SealableShardingStrategy(owner);
          return strategy;
        },
      });
      manager = created;
      // Events of a disposed session never reach the connection; they only prove
      // the SDK still has something running, so the manager is destroyed again.
      const emit = (event: DiscordGatewayEvent): void => {
        if (disposed) {
          void retire(created).catch(() => undefined);
          return;
        }
        listener?.(event);
      };
      created.on(WebSocketShardEvents.Ready, (data) => {
        try {
          const ready = parseReady(data);
          emit({ kind: 'ready', user: ready.user, applicationId: ready.applicationId });
        } catch (error) {
          // Without a readable identity there is no session to run; `connect`
          // fails with this once the SDK reports the handshake done.
          unreadableReady ??= error instanceof DiscordPayloadError ? error : new DiscordPayloadError('a READY event');
          emit({ kind: 'error', error: unreadableReady });
        }
      });
      created.on(WebSocketShardEvents.Resumed, () => emit({ kind: 'resumed' }));
      created.on(WebSocketShardEvents.Closed, (code) => emit({ kind: 'closed', code }));
      created.on(WebSocketShardEvents.Error, (error) => emit({ kind: 'error', error }));
      created.on(WebSocketShardEvents.SocketError, (error) => emit({ kind: 'error', error }));
      created.on(WebSocketShardEvents.Dispatch, (payload) => emit({ kind: 'dispatch', payload }));
      try {
        await created.connect();
      } finally {
        // A connect abandoned by `destroy` can settle long after it: whatever it
        // spawned in the meantime must not outlive the session.
        if (disposed) {
          await retire(created).catch(() => undefined);
        }
      }
      if (disposed) {
        throw new Error('the Gateway session was closed before it opened');
      }
      if (unreadableReady !== undefined) {
        throw unreadableReady;
      }
    },
    destroy: async () => {
      disposed = true;
      listener = undefined;
      const current = manager;
      if (current !== undefined) {
        destroying ??= retire(current);
        await destroying;
      }
    },
  };
}

/** The real link: one REST client shared by the transport and the Gateway's session lookup. */
export function createDiscordLink(token: string, options: DiscordSdkOptions = {}): DiscordLink {
  const rest = createDiscordRest(token, options.rest);
  const createManager = options.createManager ?? ((managerOptions) => new WebSocketManager(managerOptions));
  return { transport: restTransport(rest), gateway: sdkGateway(rest, token, createManager) };
}
