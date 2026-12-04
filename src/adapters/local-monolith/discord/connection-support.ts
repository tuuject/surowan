/**
 * Vocabulary and small gates shared by the Discord connection modules.
 *
 * Nothing here opens a connection: the readiness gate only says whether the
 * Scheduler may hand Discord work to whatever instance currently exists.
 */

import {
  type ImConnectionRegistry,
  ImConnectionReadiness,
  type ImConnectionState,
  sameConnectionState,
} from '../../../platform/im-connection.ts';
import { connectionStateOfSource } from '../../../platform/im-token.ts';
import { messageOf, waitFor } from '../runtime/support.ts';
import type { DiscordChannelDirectory } from './channels.ts';
import type { DiscordTokenSource } from './connection-token.ts';
import type { DiscordEventHandler } from './events.ts';
import type { DiscordIdentity } from './identity.ts';
import type { DiscordLink } from './transport.ts';

/**
 * Whether Discord work may start right now: the registry's answer for a live
 * connection plus the window in which an instance is being replaced.
 */
export class DiscordReadiness extends ImConnectionReadiness {
  constructor(connections: ImConnectionRegistry) {
    super(connections, 'discord');
  }
}

/** What the runtime provides once it exists. */
export interface DiscordConnectionHooks {
  /**
   * Builds the event handler for a freshly identified bot. Called once per
   * instance, so a replaced token gets a handler that knows its own identity
   * and reads the channel directory of its own session (what Discord says each
   * channel is).
   */
  readonly createEvents: (
    me: DiscordIdentity,
    channels: DiscordChannelDirectory,
    /** Ends when this instance stops: work an event started must not begin after it. */
    lifetime: AbortSignal,
  ) => DiscordEventHandler;
}

/** One live bot connection: everything a running instance owns. */
export interface RunningDiscord {
  readonly token: string;
  readonly me: DiscordIdentity;
  readonly link: DiscordLink;
  readonly events: DiscordEventHandler;
  readonly channels: DiscordChannelDirectory;
  /** Aborted when this instance stops (its Gateway closes, its token is replaced or removed, the process shuts down). */
  readonly lifetime: AbortController;
  /** Orders handler calls: an asynchronous handler never interleaves with the next event. */
  queue: Promise<void>;
  stopped: boolean;
  networkError: boolean;
}

export { messageOf, waitFor };

/** The state a token source alone implies; a token means "try to connect". */
export const stateOfSource = (source: DiscordTokenSource, now: Date): ImConnectionState =>
  connectionStateOfSource(source, now);

export const sameState = sameConnectionState;
