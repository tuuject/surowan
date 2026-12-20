import type { ConnectionApplySummary, ConnectionPatch, ConnectionState, ConnectionViewBase } from './connection.ts';
import { call, writeHeaders } from './core.ts';

export type TelegramConfigError = 'unauthorized' | 'conflict' | 'token_unreadable';

export type TelegramConnectionState = ConnectionState<TelegramConfigError>;

export interface TelegramView extends ConnectionViewBase<TelegramConfigError> {
  readonly telegram_section_present: boolean;
}

export type TelegramUpdateResponse = TelegramView & { readonly apply: ConnectionApplySummary };

export function getTelegram(signal?: AbortSignal): Promise<TelegramView> {
  return call<TelegramView>('/telegram', signal === undefined ? undefined : { signal });
}

/**
 * Saves any combination of token, bucket timing, trigger keywords and
 * bot-message policy in one revision-checked write; `token: null` clears it.
 */
export function patchTelegram(body: ConnectionPatch, revision: string): Promise<TelegramUpdateResponse> {
  return call<TelegramUpdateResponse>('/telegram', {
    method: 'PATCH',
    headers: writeHeaders(revision),
    body: JSON.stringify(body),
  });
}
