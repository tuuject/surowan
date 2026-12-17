import type { BucketTimingUpdate, ConnectionApplySummary, ConnectionState, ConnectionViewBase } from './connection.ts';
import { call, writeHeaders } from './core.ts';
import type { SecretInput } from './keychain.ts';

export type TelegramConfigError = 'unauthorized' | 'conflict' | 'token_unreadable';

export type TelegramConnectionState = ConnectionState<TelegramConfigError>;

export interface TelegramView extends ConnectionViewBase<TelegramConfigError> {
  readonly telegram_section_present: boolean;
}

export type TelegramUpdateResponse = TelegramView & { readonly apply: ConnectionApplySummary };

export function getTelegram(): Promise<TelegramView> {
  return call<TelegramView>('/telegram');
}

/** `null` clears the token; the endpoint never deletes the whole `telegram` section. */
export function putTelegram(token: SecretInput | null, revision: string): Promise<TelegramUpdateResponse> {
  return call<TelegramUpdateResponse>('/telegram', {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify({ token }),
  });
}

/** Hot-applied: the next batch opens with the new timing; batches already collecting keep theirs. */
export function putTelegramBucketTiming(update: BucketTimingUpdate, revision: string): Promise<TelegramUpdateResponse> {
  return call<TelegramUpdateResponse>('/telegram/bucket-timing', {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify(update),
  });
}

/**
 * Hot-applied: the next message from another bot follows the new value, and
 * every running Telegram invocation stops.
 */
export function putTelegramBotMessages(enabled: boolean, revision: string): Promise<TelegramUpdateResponse> {
  return call<TelegramUpdateResponse>('/telegram/bot-messages', {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify({ process_bot_messages: enabled }),
  });
}

/** Hot-applied: participation rules recompile with the new global keywords. */
export function putTelegramTriggerKeywords(
  keywords: readonly string[] | null,
  revision: string,
): Promise<TelegramUpdateResponse> {
  return call<TelegramUpdateResponse>('/telegram/trigger-keywords', {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify({ trigger_keywords: keywords }),
  });
}
