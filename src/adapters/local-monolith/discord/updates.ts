/**
 * The live event handler the connection manager installs for a Discord
 * instance: a message is ingested, a mention starts the typing indicator, a
 * channel seen for the first time gets its title, a slash command is answered,
 * and the scheduler wakes. The
 * composition root wires one factory and never sees a Gateway payload.
 */

import { DiscordCommandEdge } from '../../../ingress/discord-ingestion/commands.ts';
import type { DiscordIngestion, IngestResult } from '../../../ingress/discord-ingestion/index.ts';
import type { BotCommandService } from '../../../orchestration/bot-commands/index.ts';
import type { ImHost } from '../../../platform/im-host/index.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import { activeSleepUntil } from '../../../store/sleep.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { logEvent, resolveConversation } from '../runtime/support.ts';
import type { DiscordEventHandler } from './events.ts';
import { createInteractionHandler } from './interactions.ts';
import type { DiscordTransport } from './transport.ts';

export interface DiscordEventHandlerDeps {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly ingestion: DiscordIngestion;
  /** The bot account of the connection; a command that names it is about the bot itself. */
  readonly botId: string;
  /** The host whose typing indicator a mention starts. */
  readonly host: ImHost;
  /** Wakes the scheduler so stored work is picked up without waiting a tick. */
  readonly wake: () => void;
  /** Applies what the Gateway knows about a channel (its title, its guild) to a Chat that now exists. */
  readonly syncChannels: () => void;
  /** Runs the slash commands the edge lets through. */
  readonly commands: BotCommandService;
  /** The REST transport of the connection of the moment; the answer to a command leaves through it. */
  readonly transport: () => DiscordTransport | undefined;
  /** Ends when the connection this handler belongs to stops. */
  readonly lifetime: AbortSignal;
  /** Masks anything the process knows to be secret in a line that is about to be logged. */
  readonly redact: (text: string) => string;
}

export function createDiscordEventHandler(deps: DiscordEventHandlerDeps): DiscordEventHandler {
  const interactions = createInteractionHandler({
    edge: new DiscordCommandEdge(deps.store, deps.configStore, deps.commands, deps.botId),
    commands: deps.commands,
    transport: deps.transport,
    wake: deps.wake,
    syncChannels: deps.syncChannels,
    lifetime: deps.lifetime,
    redact: deps.redact,
  });
  const after = (result: IngestResult, dispatch: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE'): void => {
    if (result.malformed === true) {
      // Only the event's name: the payload is a stranger's text and stays out of the log.
      logEvent('discord_event_malformed', { dispatch });
      return;
    }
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
    // The scheduler only has something new to look at when a bucket was touched;
    // a message nobody stored (another channel, an echo, a preview) is not it.
    if (result.bucketId !== undefined) {
      deps.wake();
    }
  };
  return {
    messageCreate: (message) => after(deps.ingestion.ingest(message), 'MESSAGE_CREATE'),
    messageUpdate: (message) => after(deps.ingestion.update(message), 'MESSAGE_UPDATE'),
    interactionCreate: interactions.handle,
    settled: interactions.settled,
  };
}
