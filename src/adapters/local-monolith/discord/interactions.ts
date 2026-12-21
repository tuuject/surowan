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
 * Only the acknowledgement happens inside the connection's ordered event queue:
 * it is what has a deadline, and acknowledging in the order interactions arrived
 * keeps the three seconds of each from depending on the commands before it.
 * Running the command and writing its answer happen after, outside the queue,
 * one chat at a time in the order they were acknowledged. Commands that are still
 * running when the connection stops are waited for (`settled`), so the store is
 * never closed under one.
 *
 * What a deferred response is shown as cannot be changed afterwards, so a
 * command that turns out not to deserve its public audience (it was refused on a
 * second look, it failed, its detail is not for the channel) deletes its
 * response and answers its caller privately in a new message instead of editing
 * its text into the channel.
 *
 * Command answers are deterministic bot responses, not model output: they do
 * not pass through the host's delivery or the `send` tool, and like every
 * Discord message the bot makes they carry a mention lock that resolves nobody.
 */

import { DiscordAPIError, HTTPError, RateLimitError } from '@discordjs/rest';
import type { RunnableCommand } from '../../../ingress/discord-ingestion/commands.ts';
import type { DiscordCommandEdge } from '../../../ingress/discord-ingestion/commands.ts';
import { type InteractionEnvelope, parseEnvelope } from '../../../ingress/discord-ingestion/interaction.ts';
import type { CommandOutcome } from '../../../orchestration/bot-commands/index.ts';
import type { BotCommandService } from '../../../orchestration/bot-commands/index.ts';
import { commandMessages } from '../../../orchestration/bot-commands/messages/index.ts';
import { type ChatLanguage, DEFAULT_CHAT_LANGUAGE } from '../../../platform/chat-language.ts';
import { logEvent } from '../runtime/support.ts';
import { isInteractionAlreadyAcknowledged } from './failures.ts';
import {
  DISCORD_EPHEMERAL,
  type DiscordCommandMentions,
  type DiscordInteractionCallback,
  type DiscordTransport,
} from './transport.ts';

/** What a member is told when the command itself failed, in the default language. */
export const COMMAND_FAILED_REPLY = commandMessages(DEFAULT_CHAT_LANGUAGE).commandFailed;

/**
 * What stays in the channel when a command that was announced publicly could not
 * be dismissed: nothing about why, only that nothing happened.
 */
export const COMMAND_NOT_RUN_REPLY = commandMessages(DEFAULT_CHAT_LANGUAGE).commandNotRun;

/** Discord's limit for the content of one message, in characters. */
const MESSAGE_LIMIT = 2_000;

/** The lock every command answer carries: it resolves nobody and pings nobody. */
const COMMAND_MENTIONS: DiscordCommandMentions = { parse: [] };

export interface DiscordInteractionDeps {
  readonly edge: DiscordCommandEdge;
  readonly commands: Pick<BotCommandService, 'runOutcome'>;
  /** The REST transport of the connection of the moment; undefined while Discord is not connected. */
  readonly transport: () => DiscordTransport | undefined;
  /** Wakes the scheduler: a command may have changed what is waiting to run. */
  readonly wake: () => void;
  /** Gives a channel that a command was the first to reach its title and guild from the Gateway's listing. */
  readonly syncChannels: () => void;
  /** Ends when the connection this handler belongs to stops: a command that has not started then never does. */
  readonly lifetime: AbortSignal;
  /** Masks anything the process knows to be secret in a line that is about to be logged. */
  readonly redact: (text: string) => string;
}

export interface DiscordInteractionHandler {
  /** Resolves once the interaction is acknowledged (or refused); the command itself runs after. */
  handle(interaction: unknown): Promise<void>;
  /** Resolves when every command already acknowledged has finished. */
  settled(): Promise<void>;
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

export function createInteractionHandler(deps: DiscordInteractionDeps): DiscordInteractionHandler {
  const running = new Set<Promise<void>>();
  /** The command each chat ran last: the next one of the chat starts when it ends. */
  const tails = new Map<string, Promise<void>>();

  /**
   * What a log line may say about a failure. A REST failure carries URLs that hold
   * the interaction token and a body that holds the command's answer, so only its
   * status and Discord's error code are kept; anything else is masked first.
   */
  const describe = (error: unknown): Record<string, string | number> => {
    if (error instanceof DiscordAPIError) {
      return { status: error.status, discord_code: Number(error.code) };
    }
    if (error instanceof HTTPError) {
      return { status: error.status };
    }
    if (error instanceof RateLimitError) {
      return { status: 429 };
    }
    return { error: deps.redact(error instanceof Error ? error.message : String(error)) };
  };

  /**
   * Sends the first callback of an interaction. `false` means nothing was
   * accepted: either it was already answered (a redelivery, which is expected
   * and silent) or the request failed (logged).
   */
  async function acknowledge(
    transport: DiscordTransport,
    envelope: InteractionEnvelope,
    callback: DiscordInteractionCallback,
  ): Promise<boolean> {
    try {
      await transport.respondToInteraction(envelope.id, envelope.token, callback, deps.lifetime);
      return true;
    } catch (error) {
      if (!isInteractionAlreadyAcknowledged(error)) {
        logEvent('command_reply_failed', { stage: 'acknowledge', ...describe(error) });
      }
      return false;
    }
  }

  /** The caller's own, private answer to a command whose response went out publicly or not at all. */
  async function answerPrivately(
    transport: DiscordTransport,
    envelope: InteractionEnvelope,
    visibility: RunnableCommand['visibility'],
    text: string,
    language: ChatLanguage,
  ): Promise<void> {
    const content = fitReply(text);
    try {
      if (visibility === 'caller') {
        // The deferred response is already private: its edit is the private answer.
        await transport.editInteractionResponse(
          envelope.applicationId,
          envelope.token,
          { content, allowed_mentions: COMMAND_MENTIONS },
          deps.lifetime,
        );
        return;
      }
      try {
        await transport.deleteInteractionResponse(envelope.applicationId, envelope.token, deps.lifetime);
      } catch (error) {
        // A follow-up sent now would be taken as an edit of the public response and
        // keep its audience, so the text must not be sent. All that may stay in the
        // channel is that nothing ran.
        logEvent('command_reply_failed', { stage: 'dismiss', ...describe(error) });
        await transport.editInteractionResponse(
          envelope.applicationId,
          envelope.token,
          { content: commandMessages(language).commandNotRun, allowed_mentions: COMMAND_MENTIONS },
          deps.lifetime,
        );
        return;
      }
      await transport.createInteractionFollowup(
        envelope.applicationId,
        envelope.token,
        { content, flags: DISCORD_EPHEMERAL, allowed_mentions: COMMAND_MENTIONS },
        deps.lifetime,
      );
    } catch (error) {
      logEvent('command_reply_failed', { stage: 'private', ...describe(error) });
    }
  }

  /** Everything after the acknowledgement: admit, run, and say what came of it. */
  async function answer(
    transport: DiscordTransport,
    envelope: InteractionEnvelope,
    screened: RunnableCommand,
  ): Promise<void> {
    if (deps.lifetime.aborted) {
      // The connection that acknowledged this command is gone; a replacement does not run its commands.
      return;
    }
    const logged = { command: screened.command.name, chat_id: screened.chat.hostChatId.toString() };
    const language = deps.edge.languageOf(screened.chat);
    const messages = commandMessages(language);
    let admission: ReturnType<DiscordCommandEdge['admit']>;
    try {
      admission = deps.edge.admit(screened);
    } catch (error) {
      logEvent('command_failed', { ...logged, stage: 'admit', ...describe(error) });
      admission = { kind: 'reject', reply: messages.commandFailed };
    }
    if (admission.kind === 'reject') {
      await answerPrivately(transport, envelope, screened.visibility, admission.reply, language);
      return;
    }
    if (admission.chatCreated) {
      deps.syncChannels();
    }
    let outcome: CommandOutcome;
    try {
      outcome = await deps.commands.runOutcome(screened.command, screened.chat, screened.sender);
    } catch (error) {
      logEvent('command_failed', { ...logged, stage: 'run', ...describe(error) });
      outcome = { kind: 'failed', text: messages.commandFailed };
    }
    // A command may have changed what is waiting to run (`/resume`): the scheduler
    // hears of it now, not after the answer has been written, which can fail or
    // take as long as Discord does.
    deps.wake();
    if (outcome.kind !== 'done') {
      await answerPrivately(transport, envelope, screened.visibility, outcome.text, language);
      return;
    }
    try {
      await transport.editInteractionResponse(
        envelope.applicationId,
        envelope.token,
        { content: fitReply(outcome.text), allowed_mentions: COMMAND_MENTIONS },
        deps.lifetime,
      );
      logEvent('command_reply_sent', logged);
    } catch (error) {
      logEvent('command_reply_failed', { ...logged, stage: 'edit', ...describe(error) });
    }
  }

  return {
    handle: async (interaction) => {
      const envelope = parseEnvelope(interaction);
      if (envelope === undefined) {
        return;
      }
      let screened: ReturnType<DiscordCommandEdge['screen']>;
      try {
        screened = deps.edge.screen(interaction);
      } catch (error) {
        // An interaction nobody answers shows its caller an error of Discord's own;
        // a command that could not even be looked at gets the same private notice as one that failed.
        logEvent('command_failed', { stage: 'screen', ...describe(error) });
        screened = { kind: 'reject', reply: commandMessages(DEFAULT_CHAT_LANGUAGE).commandFailed };
      }
      if (screened.kind === 'ignore') {
        return;
      }
      const transport = deps.transport();
      if (transport === undefined) {
        return;
      }
      if (screened.kind === 'reject') {
        await acknowledge(transport, envelope, {
          type: 4,
          data: { content: fitReply(screened.reply), flags: DISCORD_EPHEMERAL, allowed_mentions: COMMAND_MENTIONS },
        });
        return;
      }
      // The visibility of a deferred response is fixed here and cannot be changed
      // by the edit that follows. A refused acknowledgement because the
      // interaction is already answered means the Gateway redelivered it: the
      // first delivery ran the command, so this one must not.
      const acknowledged = await acknowledge(transport, envelope, {
        type: 5,
        ...(screened.visibility === 'caller' ? { data: { flags: DISCORD_EPHEMERAL } } : {}),
      });
      if (!acknowledged) {
        return;
      }
      // The command runs behind the acknowledgement, chat by chat: two commands
      // of one chat never overlap, and one chat never holds up another.
      const key = screened.chat.hostChatId.toString();
      const task = (tails.get(key) ?? Promise.resolve())
        .then(() => answer(transport, envelope, screened))
        .catch((error: unknown) => {
          logEvent('command_failed', { stage: 'answer', ...describe(error) });
        });
      tails.set(key, task);
      running.add(task);
      void task.finally(() => {
        running.delete(task);
        if (tails.get(key) === task) {
          tails.delete(key);
        }
      });
    },
    settled: async () => {
      while (running.size > 0) {
        await Promise.allSettled([...running]);
      }
    },
  };
}
