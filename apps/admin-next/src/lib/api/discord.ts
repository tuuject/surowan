import type { ConnectionApplySummary, ConnectionPatch, ConnectionState, ConnectionViewBase } from './connection.ts';
import { call, writeHeaders } from './core.ts';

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

export function getDiscord(signal?: AbortSignal): Promise<DiscordView> {
  return call<DiscordView>('/discord', signal === undefined ? undefined : { signal });
}

/**
 * Saves any combination of token, bucket timing, trigger keywords and
 * bot-message policy in one revision-checked write; `token: null` clears it.
 */
export function patchDiscord(body: ConnectionPatch, revision: string): Promise<DiscordUpdateResponse> {
  return call<DiscordUpdateResponse>('/discord', {
    method: 'PATCH',
    headers: writeHeaders(revision),
    body: JSON.stringify(body),
  });
}
