/**
 * The slash commands registered with Discord: the neutral catalog's Discord
 * entries, worded for Discord, with the one optional argument `/model` and
 * `/effort` take and the member `/ignorethem` and `/unignorethem` need. The
 * list is registered as a whole on every connection, so a command added to the
 * catalog reaches Discord without a separate step and one the catalog dropped
 * disappears.
 */

import {
  DISCORD_ARGUMENT_COMMANDS,
  DISCORD_COMMAND_ARGUMENT_OPTION,
  DISCORD_MEMBER_OPTION,
} from '../../../ingress/discord-ingestion/commands.ts';
import {
  type BotCommandCatalogEntry,
  commandListing,
  commandsFor,
  isControlCommandName,
  MEMBER_TARGET_COMMANDS,
} from '../../../orchestration/bot-commands/catalog.ts';
import { DEFAULT_CHAT_LANGUAGE } from '../../../platform/chat-language.ts';
import type { DiscordCommandDefinition, DiscordCommandOption } from './transport.ts';

/** Discord's limit for a command description, in characters. */
const DESCRIPTION_LIMIT = 100;

/** What the option of each command that takes one asks for; Discord shows it next to the option. */
const ARGUMENT_HINTS: Readonly<Record<string, string>> = {
  model: '序号、page 页码，或 default 清除本群覆盖',
  effort: '思考强度级别，或 default 清除本群覆盖',
  ignorethem: '要忽略的成员：@ TA，或填写用户 ID',
  unignorethem: '要恢复接收的成员：@ TA，或填写用户 ID',
};

/** The one option of a command, or `undefined` when it takes none. */
function optionOf(entry: BotCommandCatalogEntry): DiscordCommandOption | undefined {
  const hint = ARGUMENT_HINTS[entry.name];
  if (!isControlCommandName(entry.name) || hint === undefined) {
    return undefined;
  }
  if (MEMBER_TARGET_COMMANDS.has(entry.name)) {
    return { type: 6, name: DISCORD_MEMBER_OPTION, description: hint, required: true };
  }
  return DISCORD_ARGUMENT_COMMANDS.has(entry.name)
    ? { type: 3, name: DISCORD_COMMAND_ARGUMENT_OPTION, description: hint, required: false }
    : undefined;
}

function definitionOf(entry: BotCommandCatalogEntry): DiscordCommandDefinition {
  // Discord has one command list for the whole server, never one per channel.
  const description = commandListing(entry, 'discord', DEFAULT_CHAT_LANGUAGE, 'every');
  if (description.length > DESCRIPTION_LIMIT) {
    throw new Error(`The description of /${entry.name} is longer than Discord accepts (${description.length})`);
  }
  const option = optionOf(entry);
  return {
    name: entry.name,
    description,
    type: 1,
    contexts: [0],
    integration_types: [0],
    ...(option === undefined ? {} : { options: [option] }),
  };
}

/** The commands to register, in catalog (menu) order. */
export function discordCommandDefinitions(): readonly DiscordCommandDefinition[] {
  return commandsFor('discord').map(definitionOf);
}
