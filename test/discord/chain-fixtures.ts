/**
 * The Discord main chain, assembled from real parts: a real SQLite store, the
 * real connection manager over a fake link (so Gateway events travel the same
 * way they do in production), the real ingestion edge, the real core runtime
 * with a faux model, and the real Discord host over a fake REST transport that
 * records every request it is asked to make.
 *
 * Only the wire is fake. Every assertion in the tests built on this lands on
 * stored rows, audit records or the exact request the REST client would send.
 */
import { fauxAssistantMessage, fauxProvider, type FauxProviderHandle, fauxToolCall } from '@earendil-works/pi-ai';
import type { GatewayMessageCreateDispatchData } from 'discord-api-types/v10';
import { createDiscordHost } from '../../src/adapters/local-monolith/discord/host.ts';
import { createDiscordEventHandler } from '../../src/adapters/local-monolith/discord/updates.ts';
import type {
  DiscordCreateMessage,
  DiscordCreatedMessage,
  DiscordTransport,
} from '../../src/adapters/local-monolith/discord/transport.ts';
import { resolveConversation } from '../../src/adapters/local-monolith/runtime/support.ts';
import { DiscordIngestion } from '../../src/ingress/discord-ingestion/index.ts';
import type { AgentRuntimeOptions } from '../../src/orchestration/agent-runtime/types.ts';
import { createCoreRuntime } from '../../src/orchestration/runtime.ts';
import type { ImHost } from '../../src/platform/im-host/index.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { resolveSystemResource } from '../../src/platform/system-resources.ts';
import { eq } from 'drizzle-orm';
import { conversations, discordMessageNumbers, messageRevisions, messages } from '../../src/store/schema/index.ts';
import { TEST_DISCORD_CHANNEL_ID, type DiscordOnlyFixtureConfig } from '../fixtures/discord-config.ts';
import { fauxRegistry } from '../helpers.ts';
import {
  BOT_USER_ID,
  type ConnectionFixture,
  closeConnectionFixtures,
  openConnectionFixture,
  type FixtureOptions,
  type FakeGateway,
  waitUntil,
} from './connection-fixtures.ts';

export { closeConnectionFixtures };

export const CHANNEL_ID = TEST_DISCORD_CHANNEL_ID;
export const OTHER_CHANNEL_ID = '1122334455667788991';
export const GUILD_ID = '1100000000000000001';
export const ALICE_ID = '987654321098765001';
export const BOB_ID = '987654321098765002';
export const BOT_ID = BOT_USER_ID;

/** The Snowflake of the n-th message a test has people send; far above 2^53 on purpose. */
export const MESSAGE_ID = (n: number): string => (1_200_000_000_000_000_000n + BigInt(n)).toString();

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
export class FakeDiscordRest implements Pick<DiscordTransport, 'createMessage' | 'sendTyping'> {
  readonly sent: SentRequest[] = [];
  readonly typing: string[] = [];
  /** Errors thrown by the next `createMessage` calls, oldest first. */
  readonly failures: unknown[] = [];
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
    this.sent.push({ channelId, body, signal });
    const failure = this.failures.shift();
    if (failure !== undefined) {
      return Promise.reject(failure instanceof Error ? failure : new Error(String(failure)));
    }
    this.#next += 4_194_304n * 1_000n;
    return Promise.resolve({ id: this.#next.toString(), timestamp: new Date().toISOString() });
  };

  sendTyping = (channelId: string): Promise<void> => {
    this.typing.push(channelId);
    return Promise.resolve();
  };

  /** The Snowflake of the n-th message the fake accepted (counting from 1). */
  snowflakeOfSent(index: number): string {
    return (1_300_000_000_000_000_000n + 4_194_304n * 1_000n * BigInt(index)).toString();
  }
}

export interface MessageOptions {
  readonly id: string;
  readonly content?: string;
  readonly channelId?: string;
  /** `null` builds a direct message, which has no guild. */
  readonly guildId?: string | null;
  readonly author?: {
    readonly id?: string;
    readonly username?: string;
    readonly globalName?: string | null;
    readonly bot?: boolean;
  };
  readonly nick?: string | null;
  readonly timestamp?: Date;
  readonly editedTimestamp?: string | null;
  readonly mentions?: readonly { readonly id: string; readonly username: string; readonly nick?: string }[];
  readonly reference?: { readonly messageId: string };
  readonly referencedMessage?: {
    readonly id: string;
    readonly content?: string;
    readonly author: { readonly id: string; readonly username: string; readonly bot?: boolean };
  };
  readonly attachments?: readonly {
    readonly id: string;
    readonly filename: string;
    readonly contentType: string;
    readonly size: number;
    readonly width?: number;
    readonly height?: number;
  }[];
  readonly stickers?: readonly string[];
  readonly type?: number;
  readonly webhookId?: string;
}

/** A Gateway `MESSAGE_CREATE` payload, shaped like Discord sends it. */
export function discordMessage(options: MessageOptions): GatewayMessageCreateDispatchData {
  const user = options.author ?? {};
  const author = {
    id: user.id ?? ALICE_ID,
    username: user.username ?? 'alice',
    discriminator: '0',
    global_name: user.globalName === undefined ? 'Alice' : user.globalName,
    avatar: null,
    ...(user.bot === undefined ? {} : { bot: user.bot }),
  };
  const message = {
    id: options.id,
    channel_id: options.channelId ?? CHANNEL_ID,
    ...(options.guildId === null ? {} : { guild_id: options.guildId ?? GUILD_ID }),
    author,
    ...(options.nick === undefined ? {} : { member: { nick: options.nick, roles: [] } }),
    content: options.content ?? '',
    timestamp: (options.timestamp ?? new Date()).toISOString(),
    edited_timestamp: options.editedTimestamp ?? null,
    tts: false,
    mention_everyone: false,
    mentions: (options.mentions ?? []).map((mention) => ({
      id: mention.id,
      username: mention.username,
      discriminator: '0',
      global_name: null,
      avatar: null,
      ...(mention.nick === undefined ? {} : { member: { nick: mention.nick, roles: [] } }),
    })),
    mention_roles: [],
    attachments: (options.attachments ?? []).map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      content_type: attachment.contentType,
      size: attachment.size,
      url: `https://cdn.discordapp.com/attachments/${options.channelId ?? CHANNEL_ID}/${options.id}/${attachment.filename}?ex=1&is=2&hm=3`,
      proxy_url: `https://media.discordapp.net/attachments/${attachment.id}/${attachment.filename}`,
      ...(attachment.width === undefined ? {} : { width: attachment.width }),
      ...(attachment.height === undefined ? {} : { height: attachment.height }),
    })),
    embeds: [],
    pinned: false,
    type: options.type ?? (options.reference === undefined ? 0 : 19),
    ...(options.reference === undefined
      ? {}
      : {
          message_reference: { message_id: options.reference.messageId, channel_id: options.channelId ?? CHANNEL_ID },
        }),
    ...(options.referencedMessage === undefined
      ? {}
      : {
          referenced_message: {
            id: options.referencedMessage.id,
            channel_id: options.channelId ?? CHANNEL_ID,
            content: options.referencedMessage.content ?? '',
            author: {
              id: options.referencedMessage.author.id,
              username: options.referencedMessage.author.username,
              discriminator: '0',
              global_name: null,
              avatar: null,
              ...(options.referencedMessage.author.bot === undefined
                ? {}
                : { bot: options.referencedMessage.author.bot }),
            },
            mentions: [],
            attachments: [],
            timestamp: new Date().toISOString(),
            edited_timestamp: null,
            type: 0,
          },
        }),
    ...(options.stickers === undefined
      ? {}
      : { sticker_items: options.stickers.map((name, index) => ({ id: `${index + 1}`, name, format_type: 1 })) }),
    ...(options.webhookId === undefined ? {} : { webhook_id: options.webhookId }),
  };
  return message as unknown as GatewayMessageCreateDispatchData;
}

export interface Chain extends ConnectionFixture {
  readonly faux: FauxProviderHandle;
  readonly rest: FakeDiscordRest;
  readonly host: ImHost;
  readonly ingestion: DiscordIngestion;
  readonly core: ReturnType<typeof createCoreRuntime>;
  readonly gateway: FakeGateway;
  /** Delivers `MESSAGE_CREATE` through the Gateway and the connection's event queue. */
  create(message: GatewayMessageCreateDispatchData): Promise<void>;
  /** Delivers `MESSAGE_UPDATE` through the Gateway and the connection's event queue. */
  update(message: GatewayMessageCreateDispatchData): Promise<void>;
  /** Waits until every event delivered so far has been handled. */
  drain(): Promise<void>;
  /** Turns the due bucket(s) into invocations as the Scheduler would once the window (15 s) has passed. */
  due(from: Date, afterMs?: number): bigint[];
  /** Runs one invocation against scripted model responses and returns its outcome. */
  run(invocationId: bigint, responses: Parameters<FauxProviderHandle['setResponses']>[0]): Promise<unknown>;
  closeChain(): Promise<void>;
}

/** Every number the Chat allocated so far, lowest first, with the Snowflake it maps to. */
export const numbersOf = (chain: Chain) =>
  chain.store.orm
    .select({ no: discordMessageNumbers.messageNo, id: discordMessageNumbers.discordMessageId })
    .from(discordMessageNumbers)
    .orderBy(discordMessageNumbers.messageNo)
    .all();

/** The stored revisions of one message number, oldest first. */
export const revisionsOf = (chain: Chain, messageNo: bigint) =>
  chain.store.orm
    .select({
      no: messageRevisions.revisionNo,
      text: messageRevisions.text,
      fragment: messageRevisions.rawFragmentJson,
    })
    .from(messageRevisions)
    .innerJoin(messages, eq(messages.id, messageRevisions.messageId))
    .where(eq(messages.messageNo, messageNo))
    .orderBy(messageRevisions.revisionNo)
    .all();

export const sendCall = (input: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall('send', input), { stopReason: 'toolUse' });
export const finish = () => fauxAssistantMessage('done');

/**
 * Opens the whole chain with a connected Discord instance. `options.config`
 * edits the fixture configuration before it is written.
 */
export async function openChain(
  options: FixtureOptions = {},
  runtime: { readonly bot?: AgentRuntimeOptions['bot'] } = {},
): Promise<Chain> {
  const rest = new FakeDiscordRest();
  const faux = fauxProvider({
    provider: 'agent',
    models: [{ id: 'agent-model', input: ['text', 'image'], contextWindow: 200_000, maxTokens: 32_768 }],
  });
  const handlers: { current?: ReturnType<typeof createDiscordEventHandler> } = {};
  const fixture = await openConnectionFixture({
    ...options,
    transport: { createMessage: rest.createMessage, sendTyping: rest.sendTyping, ...options.transport },
    createEvents: () => {
      const handler = handlers.current;
      if (handler === undefined) {
        throw new Error('the chain handler is built before the connection starts');
      }
      return handler;
    },
  });
  // The faux registry replaces the configuration's own for the whole fixture.
  const current = fixture.configStore.current();
  fixture.configStore.publish({
    config: current.config,
    hash: current.hash,
    ...fauxRegistry(faux),
  });
  const host = createDiscordHost({
    store: fixture.store,
    transport: () => fixture.holder.transport(),
    sendRate: () => ({ sendsPerWindow: 6, windowSeconds: 300 }),
  });
  const ingestion = new DiscordIngestion(fixture.store, fixture.configStore, { id: BOT_ID, username: 'bot' });
  const core = createCoreRuntime({
    store: fixture.store,
    configStore: fixture.configStore,
    secrets: new SecretStore(),
    hosts: { discord: host },
    conversation: (target) => resolveConversation(fixture.store, target),
    bot: runtime.bot ?? { id: BigInt(BOT_ID), displayName: 'Surowan', username: 'surowan' },
    systemResources: {
      skills: [],
      resolve: resolveSystemResource,
      readText: () => Promise.reject(new Error('no system resources in this fixture')),
    },
  });
  handlers.current = createDiscordEventHandler({
    store: fixture.store,
    ingestion,
    host,
    wake: () => undefined,
    syncChannels: () => fixture.manager.syncChannels(),
  });
  await fixture.manager.start(fixture.hooks);
  await waitUntil(() => fixture.status().status === 'connected');
  const link = fixture.links.at(-1);
  if (link === undefined) {
    throw new Error('the connection did not open a link');
  }
  let delivered = 0;
  const dispatch = (t: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE', d: GatewayMessageCreateDispatchData): void => {
    delivered += 1;
    link.gateway.emit({ kind: 'dispatch', payload: { t, d, op: 0, s: delivered } as never });
  };
  const chain: Chain = {
    ...fixture,
    faux,
    rest,
    host,
    ingestion,
    core,
    gateway: link.gateway,
    create: async (message) => {
      dispatch('MESSAGE_CREATE', message);
      await chain.drain();
    },
    update: async (message) => {
      dispatch('MESSAGE_UPDATE', message);
      await chain.drain();
    },
    drain: async () => {
      // The instance runs handler calls one after another on its own promise
      // queue, and the handler itself is synchronous: a few turns of the event
      // loop are enough for everything delivered so far to have been handled.
      for (let turn = 0; turn < 5; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    due: (from, afterMs = 20_000) => core.scheduler.processDue(new Date(from.getTime() + afterMs)),
    run: async (invocationId, responses) => {
      faux.setResponses(responses);
      return await core.runtime.run(invocationId, fixture.configStore.beginInvocation(), new AbortController().signal);
    },
    closeChain: async () => {
      for (const { id } of fixture.store.orm.select({ id: conversations.id }).from(conversations).all()) {
        core.conversationRuntime.cachedAgent(id)?.agent.abort();
        core.conversationRuntime.forget(id);
      }
      await fixture.close();
    },
  };
  return chain;
}

export type { DiscordOnlyFixtureConfig };
