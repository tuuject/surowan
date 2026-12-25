import type { RawConfig } from '../../../platform/config/index.ts';
import type { PreparedConfig } from '../../../plugins/service.ts';
import type { DiscordTokenSource } from '../discord/connection-token.ts';
import type { TelegramTokenSource } from '../telegram/connection-token.ts';

/**
 * What the reloader asks the running plugin services. Their state derived from
 * the configuration (resolved SecretRefs included) is prepared before anything
 * is published and adopted together with the configuration; a failed prepare
 * refuses the candidate and keeps everything as it was. Optional: absent when
 * the process runs no plugin services.
 */
export interface PluginConfigGateway {
  prepareConfig: (candidate: RawConfig) => Promise<PreparedConfig>;
}

/**
 * The Telegram token gateway. Preparing a candidate turns the configured
 * SecretRef into one of three states and never fails an apply: an unreadable
 * token is a connection problem the manager reports, not a bad file. Publishing
 * only hands the source over; the manager decides whether that means a restart,
 * a stop or nothing at all.
 */
export interface TelegramConfigGateway {
  prepare: (candidate: RawConfig) => Promise<TelegramTokenSource>;
  publish: (source: TelegramTokenSource) => void;
}

/**
 * The Discord token gateway, with the same contract as Telegram's: preparing a
 * candidate turns the configured SecretRef into one of three states and never
 * fails an apply, and publishing only hands the source to the connection
 * manager, which decides what that means (connect, stop, or nothing at all).
 */
export interface DiscordConfigGateway {
  prepare: (candidate: RawConfig) => Promise<DiscordTokenSource>;
  publish: (source: DiscordTokenSource) => void;
}
