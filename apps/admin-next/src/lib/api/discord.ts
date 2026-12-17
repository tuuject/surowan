import type { BucketTimingUpdate, ConnectionApplySummary, ConnectionState, ConnectionViewBase } from './connection.ts';
import { call, writeHeaders } from './core.ts';
import type { SecretInput } from './keychain.ts';

/**
 * Why a Discord connection cannot be fixed by waiting. `intent_missing` is the
 * Message Content switch in the Developer Portal; `gateway_refused` is a
 * Gateway close in the 4010 to 4013 range (shard, API version or intent bits).
 */
export type DiscordConfigError = 'unauthorized' | 'token_unreadable' | 'intent_missing' | 'gateway_refused';

export type DiscordConnectionState = ConnectionState<DiscordConfigError>;

export interface DiscordView extends ConnectionViewBase<DiscordConfigError> {
  readonly discord_section_present: boolean;
}

export type DiscordUpdateResponse = DiscordView & { readonly apply: ConnectionApplySummary };

export function getDiscord(): Promise<DiscordView> {
  return call<DiscordView>('/discord');
}

/** `null` clears the token; the endpoint never deletes the whole `discord` section. */
export function putDiscord(token: SecretInput | null, revision: string): Promise<DiscordUpdateResponse> {
  return call<DiscordUpdateResponse>('/discord', {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify({ token }),
  });
}

/** Hot-applied: the next batch opens with the new timing; batches already collecting keep theirs. */
export function putDiscordBucketTiming(update: BucketTimingUpdate, revision: string): Promise<DiscordUpdateResponse> {
  return call<DiscordUpdateResponse>('/discord/bucket-timing', {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify(update),
  });
}

/**
 * Hot-applied: the next message from another bot follows the new value, and
 * every running Discord invocation stops.
 */
export function putDiscordBotMessages(enabled: boolean, revision: string): Promise<DiscordUpdateResponse> {
  return call<DiscordUpdateResponse>('/discord/bot-messages', {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify({ process_bot_messages: enabled }),
  });
}

/** Hot-applied: participation rules recompile with the new global keywords. */
export function putDiscordTriggerKeywords(
  keywords: readonly string[] | null,
  revision: string,
): Promise<DiscordUpdateResponse> {
  return call<DiscordUpdateResponse>('/discord/trigger-keywords', {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify({ trigger_keywords: keywords }),
  });
}
