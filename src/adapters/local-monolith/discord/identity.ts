/**
 * Who the Discord bot is, as the connection learned it.
 *
 * The user id comes from the REST identity call and the application id from the
 * Gateway `READY`; both are Snowflakes and stay decimal strings everywhere
 * outside the store, where they become `bigint`.
 */

import type { ImConnectionBot, ImConnectionRegistry } from '../../../platform/im-connection.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { PLAYGROUND_BOT_DISPLAY_NAME } from '../runtime/support.ts';

/** The host kind every conversation, send and connection state of this adapter is stored under. */
export const DISCORD_HOST_KIND = 'discord' satisfies HostKind;

/** What the process knows about its bot while a connection is live. */
export interface DiscordIdentity {
  /** The bot user's Snowflake. */
  readonly id: string;
  readonly username: string;
  /** The application's Snowflake; commands are registered under it. */
  readonly applicationId: string;
}

/** The identity shape the registry and the panel show. */
export const identityOf = (me: DiscordIdentity): ImConnectionBot => ({ id: me.id, username: me.username });

/**
 * The bot identity the runtime records and compares against, read from the
 * connection registry on every access: a replaced token renames the bot
 * without a reload, and a process with no connection presents the Playground
 * identity, exactly as a room-only process always did.
 */
export class DiscordConnectionIdentity {
  readonly #connections: ImConnectionRegistry;

  constructor(connections: ImConnectionRegistry) {
    this.#connections = connections;
  }

  get id(): bigint {
    const bot = this.#connections.botOf(DISCORD_HOST_KIND);
    return bot === undefined ? 0n : BigInt(bot.id);
  }

  get displayName(): string {
    return this.#connections.botOf(DISCORD_HOST_KIND)?.username ?? PLAYGROUND_BOT_DISPLAY_NAME;
  }

  get username(): string | null {
    return this.#connections.botOf(DISCORD_HOST_KIND)?.username ?? null;
  }
}
