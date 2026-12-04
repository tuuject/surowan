/**
 * What the fake Discord REST records when the bot answers a slash command, and
 * the rule every command reply must obey: it carries a mention lock that
 * resolves nobody from its text.
 */
import type {
  DiscordInteractionCallback,
  DiscordInteractionEdit,
  DiscordInteractionFollowup,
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
    }
  /** The deferred response was removed, so a private answer can be sent in its place. */
  | { readonly kind: 'delete'; readonly applicationId: string; readonly token: string }
  | {
      readonly kind: 'followup';
      readonly applicationId: string;
      readonly token: string;
      readonly followup: DiscordInteractionFollowup;
    };

/** The Discord message flag that makes a response visible to its caller only. */
export const EPHEMERAL = 64;

/**
 * The mention lock of everything a command answers with: nothing resolves from
 * the text and nobody is pinged, so there is no explicit user, no role and no
 * replied-to author in it. Exactly `{ parse: [] }`.
 */
export function assertLockedMentions(allowed: unknown): void {
  const mentions = allowed as Record<string, unknown> | undefined;
  if (
    mentions === undefined ||
    !Array.isArray(mentions.parse) ||
    mentions.parse.length !== 0 ||
    Object.keys(mentions).length !== 1
  ) {
    throw new Error(`a command reply left without exactly the command mention lock: ${JSON.stringify(mentions)}`);
  }
}
