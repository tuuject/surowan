/**
 * Who the Discord bot is, as the connection learned it.
 *
 * The user id comes from the REST identity call and the application id from the
 * Gateway `READY`; both are Snowflakes and stay decimal strings everywhere
 * outside the store, where they become `bigint`.
 */

import type { ImConnectionBot } from '../../../platform/im-connection.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { PLAYGROUND_BOT_DISPLAY_NAME } from '../runtime/support.ts';
import type { DiscordInstanceHolder } from './instance.ts';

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
 * The bot identity the runtime records and compares against, read from the live
 * instance on every access: a replaced token renames the bot without a reload,
 * and a process with no running instance presents the Playground identity,
 * exactly as a room-only process always did. It follows the instance, not the
 * connection registry: the registry keeps the last known account in its
 * disabled and configuration-error states so the panel can still name the bot,
 * and a bot that is not running must not keep speaking as that account.
 */
export class DiscordConnectionIdentity {
  readonly #holder: DiscordInstanceHolder;

  constructor(holder: DiscordInstanceHolder) {
    this.#holder = holder;
  }

  get id(): bigint {
    const me = this.#holder.identity;
    return me === undefined ? 0n : BigInt(me.id);
  }

  get displayName(): string {
    return this.#holder.identity?.username ?? PLAYGROUND_BOT_DISPLAY_NAME;
  }

  get username(): string | null {
    return this.#holder.identity?.username ?? null;
  }
}
