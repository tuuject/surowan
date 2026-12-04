/**
 * The Gateway events a Discord connection hands to the rest of the process.
 *
 * The connector owns the session (identity, guild and channel bookkeeping,
 * state transitions); everything a user does reaches the process through this
 * narrow handler. A message or an interaction is data from an untrusted
 * stranger, so the handler receives the platform payload untouched and decides
 * what it means.
 */

import {
  GatewayDispatchEvents,
  type GatewayDispatchPayload,
  type GatewayInteractionCreateDispatchData,
  type GatewayMessageCreateDispatchData,
  type GatewayMessageUpdateDispatchData,
} from 'discord-api-types/v10';

/** What the process does with the three event kinds it cares about. */
export interface DiscordEventHandler {
  messageCreate(message: GatewayMessageCreateDispatchData): void | Promise<void>;
  messageUpdate(message: GatewayMessageUpdateDispatchData): void | Promise<void>;
  /** Resolves once the interaction is acknowledged; a command it started may still be running (see `settled`). */
  interactionCreate(interaction: GatewayInteractionCreateDispatchData): void | Promise<void>;
  /**
   * Resolves when work this handler started behind an event has finished (the
   * commands acknowledged and not yet answered). The connection waits for it
   * when it stops, so the store is not closed under a command that is running.
   */
  readonly settled?: () => Promise<void>;
}

/**
 * A handler that accepts every event and does nothing with it. The connection
 * is live and its state is real, but nothing is stored until an ingestion edge
 * replaces this.
 */
export const discardDiscordEvents: DiscordEventHandler = {
  messageCreate: () => undefined,
  messageUpdate: () => undefined,
  interactionCreate: () => undefined,
};

/**
 * Routes one dispatch to the handler. Every other event kind is not this
 * process's business (the connector handles guilds itself) and is ignored.
 */
export function routeDiscordEvent(payload: GatewayDispatchPayload, handler: DiscordEventHandler): void | Promise<void> {
  switch (payload.t) {
    case GatewayDispatchEvents.MessageCreate:
      return handler.messageCreate(payload.d);
    case GatewayDispatchEvents.MessageUpdate:
      return handler.messageUpdate(payload.d);
    case GatewayDispatchEvents.InteractionCreate:
      return handler.interactionCreate(payload.d);
    default:
      return undefined;
  }
}
