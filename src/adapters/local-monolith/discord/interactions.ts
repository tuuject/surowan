/**
 * Answering a slash command.
 *
 * Discord wants an answer to every interaction within three seconds, and a
 * command that writes the configuration can take longer, so every command that
 * passes the edge is acknowledged first (a deferred response, shown to the
 * channel or to the caller alone as its catalog entry says) and answered by
 * editing that response afterwards. A command the edge refuses is answered
 * once, privately, and never runs.
 *
 * Command answers are deterministic bot responses, not model output: they do
 * not pass through the host's delivery or the `send` tool, and like every
 * Discord message the bot makes they carry a mention lock that resolves nobody.
 */

import type { GatewayInteractionCreateDispatchData } from 'discord-api-types/v10';
import type { CommandScreening, DiscordCommandEdge } from '../../../ingress/discord-ingestion/commands.ts';
import { isSnowflake } from '../../../ingress/discord-ingestion/messages.ts';
import type { BotCommandService } from '../../../orchestration/bot-commands/index.ts';
import { logEvent } from '../runtime/support.ts';
import { isInteractionAlreadyAcknowledged } from './failures.ts';
import { lockedMentions } from './host.ts';
import { DISCORD_EPHEMERAL, type DiscordInteractionCallback, type DiscordTransport } from './transport.ts';

/** What a member is told when the command itself failed. */
export const COMMAND_FAILED_REPLY = '命令执行失败，请稍后再试。';

/** Discord's limit for the content of one message, in characters. */
const MESSAGE_LIMIT = 2_000;

/** An interaction token is URL material: only the characters Discord issues are let through. */
const TOKEN_PATTERN = /^[A-Za-z0-9._-]{1,500}$/;

export interface DiscordInteractionDeps {
  readonly edge: DiscordCommandEdge;
  readonly commands: Pick<BotCommandService, 'run'>;
  /** The REST transport of the connection of the moment; undefined while Discord is not connected. */
  readonly transport: () => DiscordTransport | undefined;
  /** Wakes the scheduler: a command may have changed what is waiting to run. */
  readonly wake: () => void;
  /** Gives a channel that a command was the first to reach its title and guild from the Gateway's listing. */
  readonly syncChannels: () => void;
}

/** A reply as long as Discord accepts, cut on a whole character. */
export function fitReply(text: string): string {
  if (text.length <= MESSAGE_LIMIT) {
    return text;
  }
  let cut = text.slice(0, MESSAGE_LIMIT - 1);
  if (/[\ud800-\udbff]$/.test(cut)) {
    cut = cut.slice(0, -1);
  }
  return `${cut}…`;
}

export function createInteractionHandler(
  deps: DiscordInteractionDeps,
): (interaction: GatewayInteractionCreateDispatchData) => Promise<void> {
  return async (interaction) => {
    const { id, token } = interaction;
    const applicationId = interaction.application_id;
    if (!isSnowflake(id) || !isSnowflake(applicationId) || typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
      return;
    }
    let screened: CommandScreening;
    try {
      screened = deps.edge.screen(interaction);
    } catch (error) {
      // An interaction nobody answers shows its caller an error of Discord's own;
      // a command that could not even be looked at gets the same private notice as one that failed.
      logEvent('command_failed', { error: error instanceof Error ? error.message : String(error) });
      screened = { kind: 'reject', reply: COMMAND_FAILED_REPLY };
    }
    if (screened.kind === 'ignore') {
      return;
    }
    const transport = deps.transport();
    if (transport === undefined) {
      return;
    }
    if (screened.kind === 'reject') {
      await acknowledge(transport, id, token, {
        type: 4,
        data: {
          content: fitReply(screened.reply),
          flags: DISCORD_EPHEMERAL,
          allowed_mentions: lockedMentions(undefined, false),
        },
      });
      return;
    }
    const { command, chat, sender, visibility } = screened;
    if (screened.chatCreated) {
      deps.syncChannels();
    }
    const logged = { command: command.name, chat_id: chat.hostChatId.toString() };
    // The visibility of a deferred response is fixed here and cannot be changed
    // by the edit that follows. A refused acknowledgement because the
    // interaction is already answered means the Gateway redelivered it: the
    // first delivery ran the command, so this one must not.
    const acknowledged = await acknowledge(transport, id, token, {
      type: 5,
      ...(visibility === 'caller' ? { data: { flags: DISCORD_EPHEMERAL } } : {}),
    });
    if (!acknowledged) {
      return;
    }
    let text: string;
    try {
      text = await deps.commands.run(command, chat, sender);
    } catch (error) {
      logEvent('command_failed', { ...logged, error: error instanceof Error ? error.message : String(error) });
      text = COMMAND_FAILED_REPLY;
    }
    try {
      await transport.editInteractionResponse(
        applicationId,
        token,
        { content: fitReply(text), allowed_mentions: lockedMentions(undefined, false) },
        undefined,
      );
      logEvent('command_reply_sent', logged);
    } catch (error) {
      logEvent('command_reply_failed', { ...logged, error: error instanceof Error ? error.message : String(error) });
    }
    deps.wake();
  };
}

/**
 * Sends the first callback of an interaction. `false` means nothing was
 * accepted: either it was already answered (a redelivery, which is expected
 * and silent) or the request failed (logged).
 */
async function acknowledge(
  transport: DiscordTransport,
  interactionId: string,
  token: string,
  callback: DiscordInteractionCallback,
): Promise<boolean> {
  try {
    await transport.respondToInteraction(interactionId, token, callback, undefined);
    return true;
  } catch (error) {
    if (!isInteractionAlreadyAcknowledged(error)) {
      logEvent('command_reply_failed', {
        interaction_id: interactionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return false;
  }
}
