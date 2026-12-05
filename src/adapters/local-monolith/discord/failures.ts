/**
 * What a Discord failure means for the connection: unusable configuration (the
 * user must act, retrying is pointless), or a transient problem (back off and
 * try again).
 *
 * The classification reads the REST client's error classes and the Gateway
 * close codes, and nothing else: a message string is never parsed.
 */

import { DiscordAPIError, HTTPError, RateLimitError } from '@discordjs/rest';
import type { ImConnectionConfigError } from '../../../platform/im-connection.ts';
import type { ImDeliveryFailure } from '../../../platform/im-host/delivery.ts';
import { DiscordPayloadError } from './payloads.ts';

/** The token was rejected by the Gateway. */
export const CLOSE_AUTHENTICATION_FAILED = 4004;
/** The shard the session identified with is not valid. */
export const CLOSE_INVALID_SHARD = 4010;
/** The bot is in too many guilds for the one shard it runs. */
export const CLOSE_SHARDING_REQUIRED = 4011;
/** The Gateway version the session asked for does not exist. */
export const CLOSE_INVALID_API_VERSION = 4012;
/** The intent bitfield the session sent is not valid. */
export const CLOSE_INVALID_INTENTS = 4013;
/** The bot requested a privileged intent the application has not been granted. */
export const CLOSE_DISALLOWED_INTENTS = 4014;

/**
 * The Gateway close codes that end a session for good: the SDK stops
 * reconnecting on every one of them, and so does the manager, because nothing
 * the process does by itself changes the answer. A rejected token and a
 * missing intent are the operator's to fix; the shard, version and intent
 * bitfield codes (4010–4013) say the Gateway refused the shape of the session,
 * which only a different build or a sharded deployment can change. Every other
 * close code is a connection the SDK resumes or re-identifies by itself.
 */
export function gatewayConfigFailure(code: number): ImConnectionConfigError | undefined {
  switch (code) {
    case CLOSE_AUTHENTICATION_FAILED:
      return 'unauthorized';
    case CLOSE_DISALLOWED_INTENTS:
      return 'intent_missing';
    case CLOSE_INVALID_SHARD:
    case CLOSE_SHARDING_REQUIRED:
    case CLOSE_INVALID_API_VERSION:
    case CLOSE_INVALID_INTENTS:
      return 'gateway_refused';
    default:
      return undefined;
  }
}

/** A REST failure that says the token itself is unusable (401), as opposed to the network being down. */
export function discordConfigFailure(error: unknown): ImConnectionConfigError | undefined {
  return error instanceof DiscordAPIError && error.status === 401 ? 'unauthorized' : undefined;
}

/**
 * How long Discord asked the caller to wait before the next request, in
 * milliseconds; undefined when it asked for nothing usable (no rate limit, or a
 * value that is not a finite, non-negative number).
 */
export function discordRetryDelayMs(error: unknown): number | undefined {
  if (error instanceof RateLimitError && Number.isFinite(error.retryAfter) && error.retryAfter >= 0) {
    return error.retryAfter;
  }
  return undefined;
}

/**
 * Raised when the host has no live Discord connection to publish through. It is
 * a connection state, not a network failure: nothing was sent, and the caller
 * must be told so, so the delivery is a known permanent refusal.
 */
export class DiscordUnavailableError extends Error {
  constructor() {
    super('this process has no Discord connection');
    this.name = 'DiscordUnavailableError';
  }
}

/**
 * The delivery failure of a request that was aborted. `requestIssued` says
 * whether a REST call was already on its way: if it was, Discord may have
 * accepted it before the abort landed and the outcome is unknown; if the abort
 * came first, nothing was sent and the refusal is known.
 */
export function abortedDiscordDelivery(requestIssued = true): ImDeliveryFailure {
  return {
    reason: 'aborted',
    code: 'discord_aborted',
    outcomeUnknown: requestIssued,
    description: requestIssued ? 'the request was aborted' : 'the request was aborted before it was sent',
  };
}

/**
 * What a failed Discord request means for the send that made it.
 *
 * The REST client is built to surface every failure instead of retrying it, so
 * the class and status here are all the evidence there is: a 429 (or the
 * client refusing to send because the route is exhausted) never reached
 * Discord and carries the wait it asked for; a 5xx may have been accepted
 * before it failed, so its outcome is unknown; any other status is a rejection
 * of this very request. Anything without a status never produced an answer.
 */
export function classifyDiscordDeliveryError(error: unknown): ImDeliveryFailure {
  if (error instanceof DiscordUnavailableError) {
    return { reason: 'permanent', code: 'discord_unavailable', outcomeUnknown: false, description: error.message };
  }
  if (error instanceof RateLimitError) {
    return {
      reason: 'rate_limited',
      code: 'discord_429',
      outcomeUnknown: false,
      retryAfterSeconds: Math.max(0, Math.ceil(error.retryAfter / 1_000)),
      description: 'Discord asked the bot to slow down',
    };
  }
  if (error instanceof DiscordAPIError || error instanceof HTTPError) {
    const code = `discord_${error.status}`;
    if (error.status >= 500) {
      return { reason: 'transient', code, outcomeUnknown: true, description: error.message };
    }
    return {
      reason: 'permanent',
      code,
      outcomeUnknown: false,
      description: error instanceof DiscordAPIError ? `${error.message} (Discord error ${error.code})` : error.message,
    };
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return abortedDiscordDelivery();
  }
  if (error instanceof DiscordPayloadError) {
    // Discord answered with success, but not with anything this client can read:
    // the message may exist, so a repeat could send it twice.
    return {
      reason: 'transient',
      code: 'discord_response_unreadable',
      outcomeUnknown: true,
      description: 'Discord answered the request but its answer could not be read',
    };
  }
  return { reason: 'network', code: 'discord_network', outcomeUnknown: true, description: 'Discord was unreachable' };
}

/** Discord's JSON error code for answering an interaction that already has its answer. */
const INTERACTION_ALREADY_ACKNOWLEDGED = 40060;

/**
 * Whether the failure says the interaction was already answered: the Gateway
 * delivered it twice, and the first delivery owns the answer.
 */
export function isInteractionAlreadyAcknowledged(error: unknown): boolean {
  return error instanceof DiscordAPIError && error.code === INTERACTION_ALREADY_ACKNOWLEDGED;
}
