/**
 * The slash commands registered with Discord: the neutral catalog's Discord
 * entries, worded for Discord, with the one optional argument `/model` and
 * `/effort` take. The list is registered as a whole on every connection, so a
 * command added to the catalog reaches Discord without a separate step and one
 * the catalog dropped disappears.
 */

import {
  DISCORD_ARGUMENT_COMMANDS,
  DISCORD_COMMAND_ARGUMENT_OPTION,
} from '../../../ingress/discord-ingestion/commands.ts';
import {
  type BotCommandCatalogEntry,
  commandListing,
  commandsFor,
  isControlCommandName,
} from '../../../orchestration/bot-commands/catalog.ts';
import type { DiscordCommandDefinition } from './transport.ts';

/** Discord's limit for a command description, in characters. */
const DESCRIPTION_LIMIT = 100;

/** What each argument command asks for; Discord shows it next to the option. */
const ARGUMENT_HINTS: Readonly<Record<string, string>> = {
  model: '序号、page 页码，或 default 清除本群覆盖',
  effort: '思考强度级别，或 default 清除本群覆盖',
};

function definitionOf(entry: BotCommandCatalogEntry): DiscordCommandDefinition {
  const description = commandListing(entry, 'discord');
  if (description.length > DESCRIPTION_LIMIT) {
    throw new Error(`The description of /${entry.name} is longer than Discord accepts (${description.length})`);
  }
  const hint =
    isControlCommandName(entry.name) && DISCORD_ARGUMENT_COMMANDS.has(entry.name)
      ? ARGUMENT_HINTS[entry.name]
      : undefined;
  return {
    name: entry.name,
    description,
    type: 1,
    contexts: [0],
    integration_types: [0],
    ...(hint === undefined
      ? {}
      : { options: [{ type: 3, name: DISCORD_COMMAND_ARGUMENT_OPTION, description: hint, required: false }] }),
  };
}

/** The commands to register, in catalog (menu) order. */
export function discordCommandDefinitions(): readonly DiscordCommandDefinition[] {
  return commandsFor('discord').map(definitionOf);
}
