/**
 * Who the Discord bot is, as the connection learned it.
 *
 * The user id comes from the REST identity call and the application id from the
 * Gateway `READY`; both are Snowflakes and stay decimal strings everywhere
 * outside the store, where they become `bigint`.
 */

import type { ImConnectionBot } from '../../../platform/im-connection.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';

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
