import type { SecretInput, SecretSource } from './keychain.ts';

/** What the page of a chat host's connection shows; Telegram and Discord share the shape. */
export type ConnectionStatus = 'disabled' | 'connected' | 'network_error' | 'config_error';

export interface ConnectionBot {
  readonly id: string;
  readonly username: string | null;
}

/** Mirrors the backend `ImConnectionState`; `bot` can survive later failures. */
export type ConnectionState<Reason extends string> =
  | { readonly status: 'disabled'; readonly since: string; readonly bot?: ConnectionBot }
  | { readonly status: 'connected'; readonly since: string; readonly bot: ConnectionBot }
  | { readonly status: 'network_error'; readonly since: string; readonly bot?: ConnectionBot }
  | {
      readonly status: 'config_error';
      readonly since: string;
      readonly reason: Reason;
      readonly bot?: ConnectionBot;
    };

/** Seconds; `bucket_max_seconds: null` follows the window. */
export interface BucketTiming {
  readonly bucket_window_seconds: number;
  readonly bucket_max_seconds: number | null;
  readonly bucket_bump_seconds: number;
}

/**
 * A write sends only the changed fields. `null` removes an optional override, so
 * the ceiling and the bump may be `null`; the window is required in the file and
 * can only be set to a number.
 */
export interface BucketTimingUpdate {
  readonly bucket_window_seconds?: number;
  readonly bucket_max_seconds?: number | null;
  readonly bucket_bump_seconds?: number | null;
}

export interface ConnectionApplySummary {
  readonly applied: readonly string[];
  readonly restart_required: readonly string[];
  readonly outside_serve: readonly string[];
}

/**
 * One `PATCH /api/<host>` body. Every field is optional and at least one must
 * be present; `token: null` clears the token, `trigger_keywords: null` or `[]`
 * removes the global keywords.
 */
export interface ConnectionPatch {
  readonly token?: SecretInput | null;
  readonly bucket_timing?: BucketTimingUpdate;
  readonly trigger_keywords?: readonly string[] | null;
  readonly process_bot_messages?: boolean;
}

/** The part of a host's connection page the panel treats the same way for every host. */
export interface ConnectionViewBase<Reason extends string> {
  readonly revision: string;
  readonly status: ConnectionState<Reason>;
  readonly token_configured: boolean;
  /** Panel sessions only: where the token comes from. */
  readonly token_source?: SecretSource;
  /** `saved` is the file on disk; `active` is what the running process collects new batches with. */
  readonly bucket_timing: { readonly saved: BucketTiming; readonly active: BucketTiming };
  /** Whether other bots' messages are stored: `saved` from the file, `active` from the running process. */
  readonly process_bot_messages: { readonly saved: boolean; readonly active: boolean };
  /** Global participation trigger keywords: `saved` from the file, `active` from the running process. */
  readonly trigger_keywords: {
    readonly saved: readonly string[];
    readonly active: readonly string[];
  };
}
