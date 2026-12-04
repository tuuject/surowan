/**
 * What a Discord failure means for the connection: unusable configuration (the
 * user must act, retrying is pointless), or a transient problem (back off and
 * try again).
 *
 * The classification reads the REST client's error classes and the Gateway
 * close codes, and nothing else: a message string is never parsed.
 */

import { DiscordAPIError, RateLimitError } from '@discordjs/rest';
import type { ImConnectionConfigError } from '../../../platform/im-connection.ts';

/** The token was rejected by the Gateway. */
export const CLOSE_AUTHENTICATION_FAILED = 4004;
/** The bot requested a privileged intent the application has not been granted. */
export const CLOSE_DISALLOWED_INTENTS = 4014;

/**
 * The Gateway close codes that mean "your configuration is wrong": the SDK
 * stops reconnecting on them, and so does the manager. Every other close code
 * is a connection the SDK resumes or re-identifies by itself.
 */
export function gatewayConfigFailure(code: number): ImConnectionConfigError | undefined {
  switch (code) {
    case CLOSE_AUTHENTICATION_FAILED:
      return 'unauthorized';
    case CLOSE_DISALLOWED_INTENTS:
      return 'intent_missing';
    default:
      return undefined;
  }
}

/** A REST failure that says the token itself is unusable (401), as opposed to the network being down. */
export function discordConfigFailure(error: unknown): ImConnectionConfigError | undefined {
  return error instanceof DiscordAPIError && error.status === 401 ? 'unauthorized' : undefined;
}

/** How long Discord asked the caller to wait before the next request, in milliseconds. */
export function discordRetryDelayMs(error: unknown): number | undefined {
  if (error instanceof RateLimitError) {
    return Math.max(0, error.retryAfter);
  }
  return undefined;
}
