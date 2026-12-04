/**
 * The live event handler the connection manager installs for a Discord
 * instance: a message is ingested, a mention starts the typing indicator, a
 * channel seen for the first time gets its title, and the scheduler wakes. The
 * composition root wires one factory and never sees a Gateway payload.
 */

import type { DiscordIngestion, IngestResult } from '../../../ingress/discord-ingestion/index.ts';
import type { ImHost } from '../../../platform/im-host/index.ts';
import { activeSleepUntil } from '../../../store/sleep.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { resolveConversation } from '../runtime/support.ts';
import type { DiscordEventHandler } from './events.ts';

export interface DiscordEventHandlerDeps {
  readonly store: BusinessStore;
  readonly ingestion: DiscordIngestion;
  /** The host whose typing indicator a mention starts. */
  readonly host: ImHost;
  /** Wakes the scheduler so stored work is picked up without waiting a tick. */
  readonly wake: () => void;
  /** Applies what the Gateway knows about a channel (its title, its guild) to a Chat that now exists. */
  readonly syncChannels: () => void;
}

export function createDiscordEventHandler(deps: DiscordEventHandlerDeps): DiscordEventHandler {
  const after = (result: IngestResult): void => {
    // The Chat row is created by the first message, after the Gateway's guild
    // listing; the title would otherwise wait for the next one.
    if (result.chatCreated === true) {
      deps.syncChannels();
    }
    // A sleeping bot skips queued invocations, so a status would promise a
    // reply that never comes.
    if (result.mention !== undefined && activeSleepUntil(deps.store.orm) === null) {
      const target = resolveConversation(deps.store, result.mention);
      deps.host.activity.start({ conversation: target, policy: deps.host.policy(target) }, 'until_delivery');
    }
    deps.wake();
  };
  return {
    messageCreate: (message) => after(deps.ingestion.ingest(message)),
    messageUpdate: (message) => after(deps.ingestion.update(message)),
    // Slash commands arrive with their own phase.
    interactionCreate: () => undefined,
  };
}
