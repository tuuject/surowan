/**
 * Discord's REST API as the host sees it, for the tests that drive the real
 * connection manager, ingestion edge and host over a fake wire.
 */
import type {
  DiscordCommandDefinition,
  DiscordCreatedMessage,
  DiscordCreateMessage,
  DiscordInteractionCallback,
  DiscordInteractionEdit,
  DiscordInteractionFollowup,
  DiscordTransport,
} from '../../src/adapters/local-monolith/discord/transport.ts';
import { assertLockedMentions, type InteractionCall } from './interaction-fakes.ts';

/** One request the fake REST client was asked to make. */
export interface SentRequest {
  readonly channelId: string;
  readonly body: DiscordCreateMessage;
  readonly signal: AbortSignal | undefined;
}

/**
 * Discord's REST API as the host sees it: records requests, hands out
 * Snowflakes, and fails on demand. Message ids count up from a value far above
 * 2^53 so a float round trip anywhere would be noticed.
 */
export class FakeDiscordRest
  implements
    Pick<
      DiscordTransport,
      | 'createMessage'
      | 'sendTyping'
      | 'registerCommands'
      | 'respondToInteraction'
      | 'editInteractionResponse'
      | 'deleteInteractionResponse'
      | 'createInteractionFollowup'
    >
{
  readonly sent: SentRequest[] = [];
  readonly typing: string[] = [];
  /** Every command list the bot registered, oldest first. */
  readonly registered: { readonly applicationId: string; readonly commands: readonly DiscordCommandDefinition[] }[] =
    [];
  /** The interaction callbacks and edits, in the order the bot made them. */
  readonly interactions: InteractionCall[] = [];
  /** Errors thrown by the next `createMessage` calls, oldest first. */
  readonly failures: unknown[] = [];
  /** Errors thrown by the next interaction callbacks (not the edits), oldest first. */
  readonly callbackFailures: unknown[] = [];
  /** Called right after a callback was accepted, before its answer: a test acts here while the command is in flight. */
  onRespond: ((callback: DiscordInteractionCallback) => void) | undefined;
  /** While set, an edit of a deferred response waits for it (the final REST write is slow). */
  editGate: Promise<void> | undefined;
  /** Errors thrown by the next edits of a deferred response, oldest first (after they were recorded). */
  readonly editFailures: unknown[] = [];
  /** Errors thrown by the next `deleteInteractionResponse` calls, oldest first. */
  readonly deleteFailures: unknown[] = [];
  /** How many follow-ups Discord would have taken for edits of a deferred response (the bot must never cause one). */
  followupsFoldedIntoEdits = 0;
  /** Errors thrown by the next `registerCommands` calls, oldest first. */
  readonly registerFailures: unknown[] = [];
  /** The time Discord reports for the next accepted message. */
  timestamp: () => string = () => new Date().toISOString();
  /** Overrides the id of the next accepted message (a test of what the host does with one it cannot number). */
  nextId: string | undefined;
  /** Called with every message request before it is answered (for a test that must act while one is in flight). */
  onCreate: ((request: SentRequest) => void) | undefined;
  #next = 1_300_000_000_000_000_000n;

  createMessage = (
    channelId: string,
    body: DiscordCreateMessage,
    signal: AbortSignal | undefined,
  ): Promise<DiscordCreatedMessage> => {
    // The security invariant, checked on every request of every test that uses
    // this fake: no message leaves without a mention lock that resolves nobody
    // from the text, and the only users it may ping are the ones it lists.
    const mentions = body.allowed_mentions as unknown as Record<string, unknown> | undefined;
    if (
      mentions === undefined ||
      !Array.isArray(mentions.parse) ||
      mentions.parse.length !== 0 ||
      Object.keys(mentions).some((key) => !['parse', 'users', 'replied_user'].includes(key))
    ) {
      throw new Error(`a message left without the locked allowed_mentions: ${JSON.stringify(mentions)}`);
    }
    // A request pings at most the one user a completion names, and the author
    // of the message it replies to exactly when it carries a reference.
    if (Array.isArray(mentions.users) && mentions.users.length !== 1) {
      throw new Error(`a message pinged ${mentions.users.length} explicit users: ${JSON.stringify(mentions.users)}`);
    }
    if ((mentions.replied_user === true) !== (body.message_reference !== undefined)) {
      throw new Error(
        `replied_user=${String(mentions.replied_user)} does not match the reference ${JSON.stringify(body.message_reference)}`,
      );
    }
    const request = { channelId, body, signal };
    this.sent.push(request);
    this.onCreate?.(request);
    const failure = this.failures.shift();
    if (failure !== undefined) {
      return Promise.reject(failure instanceof Error ? failure : new Error(String(failure)));
    }
    this.#next += 4_194_304n * 1_000n;
    const id = this.nextId ?? this.#next.toString();
    this.nextId = undefined;
    return Promise.resolve({ id, timestamp: this.timestamp() });
  };

  sendTyping = (channelId: string): Promise<void> => {
    this.typing.push(channelId);
    return Promise.resolve();
  };

  registerCommands = (applicationId: string, commands: readonly DiscordCommandDefinition[]): Promise<void> => {
    this.registered.push({ applicationId, commands });
    const failure = this.registerFailures.shift();
    return failure === undefined ? Promise.resolve() : Promise.reject(failure);
  };

  respondToInteraction = (
    interactionId: string,
    token: string,
    callback: DiscordInteractionCallback,
  ): Promise<void> => {
    // A reply with text carries the command mention lock; a deferral carries no text.
    if (callback.type === 4) {
      assertLockedMentions(callback.data.allowed_mentions);
    }
    this.interactions.push({ kind: 'respond', interactionId, token, callback });
    this.onRespond?.(callback);
    const failure = this.callbackFailures.shift();
    return failure === undefined ? Promise.resolve() : Promise.reject(failure);
  };

  editInteractionResponse = async (
    applicationId: string,
    token: string,
    edit: DiscordInteractionEdit,
  ): Promise<void> => {
    assertLockedMentions(edit.allowed_mentions);
    await this.editGate;
    this.interactions.push({ kind: 'edit', applicationId, token, edit });
    const failure = this.editFailures.shift();
    if (failure !== undefined) {
      throw failure;
    }
  };

  deleteInteractionResponse = (applicationId: string, token: string): Promise<void> => {
    this.interactions.push({ kind: 'delete', applicationId, token });
    const failure = this.deleteFailures.shift();
    return failure === undefined ? Promise.resolve() : Promise.reject(failure);
  };

  createInteractionFollowup = (
    applicationId: string,
    token: string,
    followup: DiscordInteractionFollowup,
  ): Promise<void> => {
    assertLockedMentions(followup.allowed_mentions);
    // What Discord does and the docs say: right after a deferred response that was never deleted, a
    // follow-up is an edit of it, whatever audience it asked for. The bot must never rely on that.
    const deferred = this.interactions.filter((call) => call.kind === 'respond' && call.token === token).at(-1);
    const removed = this.interactions.some((call) => call.kind === 'delete' && call.token === token);
    if (deferred?.kind === 'respond' && deferred.callback.type === 5 && !removed) {
      this.interactions.push({
        kind: 'edit',
        applicationId,
        token,
        edit: { content: followup.content, allowed_mentions: followup.allowed_mentions },
      });
      this.followupsFoldedIntoEdits += 1;
      return Promise.resolve();
    }
    this.interactions.push({ kind: 'followup', applicationId, token, followup });
    return Promise.resolve();
  };

  /** The Snowflake of the n-th message the fake accepted (counting from 1). */
  snowflakeOfSent(index: number): string {
    return (1_300_000_000_000_000_000n + 4_194_304n * 1_000n * BigInt(index)).toString();
  }
}
