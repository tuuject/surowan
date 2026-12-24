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
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import type { GatewayInteractionCreateDispatchData, GatewayMessageCreateDispatchData } from 'discord-api-types/v10';
import { and, eq } from 'drizzle-orm';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { createDiscordHost } from '../../src/adapters/local-monolith/discord/host.ts';
import { createDiscordEventHandler } from '../../src/adapters/local-monolith/discord/updates.ts';
import { resolveConversation } from '../../src/adapters/local-monolith/runtime/support.ts';
import { DiscordIngestion } from '../../src/ingress/discord-ingestion/index.ts';
import type { AgentRuntimeOptions } from '../../src/orchestration/agent-runtime/types.ts';
import { BotCommandService } from '../../src/orchestration/bot-commands/index.ts';
import { capability } from '../../src/capabilities/execute-tool.ts';
import { type CoreRuntimeOptions, createCoreRuntime } from '../../src/orchestration/runtime.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { resolveSystemResource } from '../../src/platform/system-resources.ts';
import {
  chats,
  conversations,
  discordMessageNumbers,
  messageRevisions,
  messages,
} from '../../src/store/schema/index.ts';
import { type DiscordOnlyFixtureConfig, TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import { fauxRegistry } from '../helpers.ts';
import {
  BOT_USER_ID,
  closeConnectionFixtures,
  type FixtureOptions,
  openConnectionFixture,
  waitUntil,
} from './connection-fixtures.ts';
import { chainMedia } from './chain-media.ts';
import type { Chain } from './chain-types.ts';
import { FakeDiscordRest } from './rest-fakes.ts';

export { closeConnectionFixtures };

export const CHANNEL_ID = TEST_DISCORD_CHANNEL_ID;
export const OTHER_CHANNEL_ID = '1122334455667788991';
export const GUILD_ID = '1100000000000000001';
export const ALICE_ID = '987654321098765001';
export const BOB_ID = '987654321098765002';
export const BOT_ID = BOT_USER_ID;

/** The Snowflake of the n-th message a test has people send; far above 2^53 on purpose. */
export const MESSAGE_ID = (n: number): string => (1_200_000_000_000_000_000n + BigInt(n)).toString();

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

/** Every number the Chat allocated so far, lowest first, with the Snowflake it maps to. */
export const numbersOf = (chain: Chain) =>
  chain.store.orm
    .select({ no: discordMessageNumbers.messageNo, id: discordMessageNumbers.discordMessageId })
    .from(discordMessageNumbers)
    .orderBy(discordMessageNumbers.messageNo)
    .all();

/**
 * The stored revisions of one message number in one Chat, oldest first. Message
 * numbers only mean something inside their Chat, so the lookup carries the
 * Chat's internal id; `chatId` defaults to the only Chat there is and the helper
 * refuses to guess when there are several.
 */
export const revisionsOf = (chain: Chain, messageNo: bigint, chatId: bigint | undefined = onlyChatOf(chain)) =>
  chain.store.orm
    .select({
      no: messageRevisions.revisionNo,
      text: messageRevisions.text,
      fragment: messageRevisions.rawFragmentJson,
    })
    .from(messageRevisions)
    .innerJoin(messages, eq(messages.id, messageRevisions.messageId))
    .where(and(eq(messages.chatId, chatId ?? -1n), eq(messages.messageNo, messageNo)))
    .orderBy(messageRevisions.revisionNo)
    .all();

/** The internal id of the one Chat the store holds; undefined while it holds none. */
function onlyChatOf(chain: Chain): bigint | undefined {
  const rows = chain.store.orm.select({ id: chats.id }).from(chats).all();
  if (rows.length > 1) {
    throw new Error('several Chats are stored: name the Chat whose revisions to read');
  }
  return rows[0]?.id;
}

export const sendCall = (input: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall('send', input), { stopReason: 'toolUse' });
export const finish = () => fauxAssistantMessage('done');

/**
 * The runtime options a test may supply on top of what the chain builds. The
 * chain owns the store, configuration, secrets, hosts, conversation and bot
 * (the ingestion side is built from the same store, so replacing any of them
 * would leave two halves that disagree) and the media wiring that goes with its
 * downloader; everything else is the test's to give, and what it gives is used
 * exactly as given.
 */
export type ChainCoreOptions = Omit<
  Partial<CoreRuntimeOptions>,
  'store' | 'configStore' | 'secrets' | 'hosts' | 'conversation' | 'bot' | 'mediaFiles' | 'toolImageStore'
>;

/**
 * Opens the whole chain with a connected Discord instance. `options.config`
 * edits the fixture configuration before it is written.
 */
export async function openChain(
  options: FixtureOptions = {},
  runtime: {
    readonly bot?: AgentRuntimeOptions['bot'];
    /**
     * What the Gateway's guild listing says the channels are, sent once the
     * connection is up. Defaults to every configured channel, and one more the
     * bot is not configured for, as text channels.
     */
    readonly channels?: readonly { readonly id: string; readonly type: number }[];
    /** Extra options of the core runtime: what the composition root would wire besides the host. */
    readonly core?: ChainCoreOptions;
    /** Attaches the pictures of the newest batch to the model input, as the composition root does. */
    readonly directImages?: boolean;
    /** Registers `read_image` behind `execute`, as the composition root's tooling does. */
    readonly readImage?: boolean;
  } = {},
): Promise<Chain> {
  const rest = new FakeDiscordRest();
  const faux = fauxProvider({
    provider: 'agent',
    models: [{ id: 'agent-model', input: ['text', 'image'], contextWindow: 200_000, maxTokens: 32_768 }],
  });
  let ingestion: DiscordIngestion | undefined;
  const waiters: (() => void)[] = [];
  const wakes: number[] = [];
  let settledCommands: () => Promise<void> = () => Promise.resolve();
  const fixture = await openConnectionFixture({
    ...options,
    transport: {
      createMessage: rest.createMessage,
      getMessage: rest.getMessage,
      getGuildMember: rest.getGuildMember,
      sendTyping: rest.sendTyping,
      registerCommands: rest.registerCommands,
      respondToInteraction: rest.respondToInteraction,
      editInteractionResponse: rest.editInteractionResponse,
      deleteInteractionResponse: rest.deleteInteractionResponse,
      createInteractionFollowup: rest.createInteractionFollowup,
      ...options.transport,
    },
    // Built from the identity the session reported, exactly as the composition
    // root does, so a replaced token gets a handler that knows its own bot.
    createEvents: (me, channels, lifetime) => {
      ingestion = new DiscordIngestion(
        fixture.store,
        fixture.configStore,
        { id: me.id, username: me.username },
        (channelId) => channels.channel(channelId)?.type,
      );
      const handler = createDiscordEventHandler({
        store: fixture.store,
        configStore: fixture.configStore,
        ingestion,
        botId: me.id,
        host,
        wake: () => wakes.push(Date.now()),
        syncChannels: () => fixture.manager.syncChannels(),
        commands,
        transport: () => fixture.holder.transport(),
        lifetime,
        redact: (text) => fixture.secrets.redact(text),
      });
      // One waiter per dispatched event, taken in the order the connection's
      // queue hands events over: a test waits for exactly its own event, however
      // many are queued ahead of it, and never for a fixed number of turns.
      const handled = async (call: () => void | Promise<void>): Promise<void> => {
        const waiter = waiters.shift();
        try {
          await call();
        } finally {
          waiter?.();
        }
      };
      settledCommands = () => handler.settled?.() ?? Promise.resolve();
      return {
        messageCreate: (message) => handled(() => handler.messageCreate(message)),
        messageUpdate: (message) => handled(() => handler.messageUpdate(message)),
        interactionCreate: (interaction) => handled(() => handler.interactionCreate(interaction)),
        settled: () => settledCommands(),
      };
    },
  });
  // The faux registry replaces the configuration's own for the whole fixture.
  const current = fixture.configStore.current();
  fixture.configStore.publish({
    config: current.config,
    hash: current.hash,
    ...fauxRegistry(faux),
  });
  const { downloader, media, profiles, toolImageStore } = chainMedia(fixture, rest);
  const host = createDiscordHost({
    store: fixture.store,
    transport: () => fixture.holder.transport(),
    sendRate: () => ({ sendsPerWindow: 6, windowSeconds: 300 }),
    profiles,
  });
  // A mention that never sends would leave its typing round pinging the fake after teardown.
  fixture.beforeClose.push(() => host.activity.stopAll());
  const core = createCoreRuntime({
    store: fixture.store,
    configStore: fixture.configStore,
    secrets: new SecretStore(),
    hosts: { discord: host },
    conversation: (target) => resolveConversation(fixture.store, target),
    bot: runtime.bot ?? { id: BigInt(BOT_ID), displayName: 'Surowan', username: 'surowan' },
    // The composition root's media wiring: files are read through the real downloader, avatars land as Chat-owned assets.
    mediaFiles: { read: (mediaId, signal) => media.readOriginalFile(mediaId, signal) },
    toolImageStore,
    systemResources: {
      skills: [],
      resolve: resolveSystemResource,
      readText: () => Promise.reject(new Error('no system resources in this fixture')),
    },
    ...(runtime.directImages === true
      ? { directImageLoader: (context, signal) => media.loadDirectImages(context.directImages, signal) }
      : {}),
    ...(runtime.readImage === true
      ? {
          capabilityTools: (context, deadline, capabilities) => [
            capability(media.createReadImageTool(context, capabilities, deadline), false),
          ],
        }
      : {}),
    ...runtime.core,
  });
  const modelSwitcher = new AgentModelSwitcher(fixture.configStore);
  const loaded = await loadConfig(fixture.configPath);
  const reloader = new ConfigReloader({
    loaded,
    store: fixture.configStore,
    modelSwitcher,
    secrets: fixture.secrets,
    validateAgentModel: () => undefined,
    onPublished: () => undefined,
  });
  const commands = new BotCommandService(
    fixture.store,
    fixture.configStore,
    core.scheduler,
    modelSwitcher,
    core.conversationRuntime,
    reloader,
  );
  await fixture.manager.start(fixture.hooks);
  await waitUntil(() => fixture.status().status === 'connected');
  const link = fixture.links.at(-1);
  if (link === undefined) {
    throw new Error('the connection did not open a link');
  }
  // The guild listing a Gateway session opens with; ingestion needs it to know a text channel from a thread.
  const listed =
    runtime.channels ??
    [...new Set([...fixture.configStore.current().config.discord.chats.map((chat) => chat.id), OTHER_CHANNEL_ID])].map(
      (id) => ({ id, type: 0 }),
    );
  link.gateway.emit({
    kind: 'dispatch',
    payload: {
      op: 0,
      s: 0,
      t: 'GUILD_CREATE',
      d: {
        id: GUILD_ID,
        name: 'Test Guild',
        channels: listed.map((channel) => ({ id: channel.id, type: channel.type, name: 'channel' })),
      },
    } as never,
  });
  const currentIngestion = (): DiscordIngestion => {
    if (ingestion === undefined) {
      throw new Error('the chain ingestion is built when the connection identifies');
    }
    return ingestion;
  };
  let delivered = 0;
  const pendingDispatches: Promise<void>[] = [];
  /** Delivers one event and resolves when the connection's handler has finished with it. */
  const dispatchAndWait = async (
    t: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE' | 'INTERACTION_CREATE',
    d: GatewayMessageCreateDispatchData | GatewayInteractionCreateDispatchData,
  ): Promise<void> => {
    delivered += 1;
    let release: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    waiters.push(release);
    pendingDispatches.push(done);
    link.gateway.emit({ kind: 'dispatch', payload: { t, d, op: 0, s: delivered } as never });
    // An event the connection drops before its handler (a stopped instance) never fires its waiter.
    await Promise.race([
      done,
      new Promise<void>((_resolve, reject) =>
        setTimeout(() => reject(new Error(`the ${t} event was never handled`)), 5_000).unref(),
      ),
    ]);
  };
  const chain: Chain = {
    ...fixture,
    faux,
    rest,
    cdn: rest.cdn,
    media,
    downloader,
    host,
    get ingestion() {
      return currentIngestion();
    },
    core,
    gateway: link.gateway,
    commands,
    reloader,
    interact: async (interaction) => {
      // Acknowledged first, then answered behind the acknowledgement: wait for both.
      await dispatchAndWait('INTERACTION_CREATE', interaction);
      await settledCommands();
    },
    acknowledge: (interaction) => dispatchAndWait('INTERACTION_CREATE', interaction),
    settled: () => settledCommands(),
    create: async (message) => {
      await dispatchAndWait('MESSAGE_CREATE', message);
    },
    update: async (message) => {
      await dispatchAndWait('MESSAGE_UPDATE', message);
    },
    wakes,
    drain: async () => {
      // Whatever was delivered has been handled once its own waiter fired; the
      // commands behind an acknowledgement are waited for on their own.
      await Promise.all(pendingDispatches);
      await settledCommands();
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
