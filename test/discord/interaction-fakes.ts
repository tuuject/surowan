/**
 * What the fake Discord REST records when the bot answers a slash command, and
 * the rule every command reply must obey: it carries a mention lock that
 * resolves nobody from its text.
 */
import type {
  DiscordInteractionCallback,
  DiscordInteractionEdit,
} from '../../src/adapters/local-monolith/discord/transport.ts';

/** One call the bot made to answer a slash command. */
export type InteractionCall =
  | {
      readonly kind: 'respond';
      readonly interactionId: string;
      readonly token: string;
      readonly callback: DiscordInteractionCallback;
    }
  | {
      readonly kind: 'edit';
      readonly applicationId: string;
      readonly token: string;
      readonly edit: DiscordInteractionEdit;
    };

/** The Discord message flag that makes a response visible to its caller only. */
export const EPHEMERAL = 64;

export function assertLockedMentions(allowed: unknown): void {
  const mentions = allowed as Record<string, unknown> | undefined;
  if (mentions === undefined || !Array.isArray(mentions.parse) || mentions.parse.length !== 0) {
    throw new Error(`a command reply left without the locked allowed_mentions: ${JSON.stringify(mentions)}`);
  }
}
