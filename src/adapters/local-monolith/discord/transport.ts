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

import { DiscordAPIError, REST, type RawFile, type RESTOptions } from '@discordjs/rest';
import { type CreateWebSocketManagerOptions, WebSocketManager } from '@discordjs/ws';
import type { GatewayDispatchPayload } from 'discord-api-types/v10';
import { Routes } from 'discord-api-types/v10';
import { sdkGateway } from './transport-gateway.ts';
import {
  type DiscordCreatedAttachment,
  type DiscordFetchedMessage,
  type DiscordGuildMember,
  parseCreatedMessage,
  parseCurrentUser,
  parseFetchedMessage,
  parseGuildMember,
} from './payloads.ts';

export type { DiscordCreatedAttachment, DiscordFetchedMessage, DiscordGuildMember };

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

/** One file uploaded with a message. */
export interface DiscordUploadFile {
  readonly name: string;
  readonly data: Uint8Array;
  readonly contentType?: string;
}

/** One option of a slash command: an optional string, or a member who must be named. */
export interface DiscordCommandOption {
  /** 3: a string; 6: a user, picked from the channel or given by id. */
  readonly type: 3 | 6;
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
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

/** The JSON error code for a user who is not a member of the guild. */
const DISCORD_UNKNOWN_MEMBER = 10007;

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
  /**
   * What Discord kept of the files uploaded with it, in upload order, with an
   * empty (`null`) slot for one that could not be read; absent for a text message.
   */
  readonly attachments?: readonly (DiscordCreatedAttachment | null)[];
}

/**
 * The REST operations the process uses. Every call takes the abort signal of
 * the work it belongs to, so a stopped run cannot leave a request behind.
 */
export interface DiscordTransport {
  /** The bot user of the token; the first request of every connection attempt. */
  getCurrentUser(signal: AbortSignal): Promise<DiscordCurrentUser>;
  /** Publishes one message into a channel, with the files that go with it. */
  createMessage(
    channelId: string,
    message: DiscordCreateMessage,
    signal: AbortSignal | undefined,
    files?: readonly DiscordUploadFile[],
  ): Promise<DiscordCreatedMessage>;
  /**
   * One message read back by id. Its attachments carry freshly signed URLs,
   * which is the only way to read an attachment whose old URL has expired.
   * `null` when Discord no longer has the message (deleted, or its channel is gone).
   */
  getMessage(channelId: string, messageId: string, signal: AbortSignal): Promise<DiscordFetchedMessage | null>;
  /**
   * One member of a guild; `null` when Discord says there is no such member
   * (they left, or never joined). A guild it does not know is a failure, not that answer.
   */
  getGuildMember(guildId: string, userId: string, signal: AbortSignal): Promise<DiscordGuildMember | null>;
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
    createMessage: async (channelId, message, signal, files) => {
      // The message may well exist when its answer cannot be read; the caller
      // reports that as an unknown outcome, never as a failure that is safe to repeat.
      const upload: RawFile[] = (files ?? []).map((file) => ({
        name: file.name,
        data: file.data,
        ...(file.contentType === undefined ? {} : { contentType: file.contentType }),
      }));
      return parseCreatedMessage(
        await rest.post(Routes.channelMessages(channelId), {
          // A message that is only files has no `content` at all: an empty string is not one.
          body: message.content === '' && upload.length > 0 ? { ...message, content: undefined } : message,
          ...(upload.length === 0 ? {} : { files: upload }),
          ...(signal === undefined ? {} : { signal }),
        }),
      );
    },
    getMessage: async (channelId, messageId, signal) => {
      try {
        return parseFetchedMessage(await rest.get(Routes.channelMessage(channelId, messageId), { signal }));
      } catch (error) {
        // A 404 (Unknown Message, or Unknown Channel once it is deleted) says the message is gone.
        if (error instanceof DiscordAPIError && error.status === 404) {
          return null;
        }
        throw error;
      }
    },
    getGuildMember: async (guildId, userId, signal) => {
      try {
        return parseGuildMember(await rest.get(Routes.guildMember(guildId, userId), { signal }));
      } catch (error) {
        // Unknown Member (10007) is Discord's answer for someone who is not (or no longer) in the
        // guild. Unknown Guild (10004) is also a 404 and means something else is wrong.
        if (error instanceof DiscordAPIError && error.status === 404 && error.code === DISCORD_UNKNOWN_MEMBER) {
          return null;
        }
        throw error;
      }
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

/** The real link: one REST client shared by the transport and the Gateway's session lookup. */
export function createDiscordLink(token: string, options: DiscordSdkOptions = {}): DiscordLink {
  const rest = createDiscordRest(token, options.rest);
  const createManager = options.createManager ?? ((managerOptions) => new WebSocketManager(managerOptions));
  return { transport: restTransport(rest), gateway: sdkGateway(rest, token, createManager) };
}
