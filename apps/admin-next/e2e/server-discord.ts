/**
 * Discord rows for the mock backend, on only when `E2E_DISCORD=1`: a Discord
 * section in the config (two channels, one with `at_only` and a group memory),
 * the stored side of those channels (chats, numbered messages, an invocation, a
 * context, a memo, a group memory, a pending alarm and a dictionary entry), and
 * a Telegram chat whose id is the very same digits as a channel's, so any list
 * that mixes hosts shows. The default fixture, the E2E suites and the docs
 * screenshots never see any of it.
 *
 * Ids are Snowflakes above 2^53 on purpose: a panel that parses one as a number
 * would show the wrong digits here.
 */
import { and, eq } from 'drizzle-orm';
import type { SqliteStore } from '../../../src/adapters/local-monolith/database.ts';
import { importDictionaryEntries } from '../../../src/plugins/dictionary/admin.ts';
import {
  buckets,
  chats,
  conversationContexts,
  conversations,
  discordMessageNumbers,
  groupMemories,
  groupMemoryLanes,
  groupMemoryRuns,
  hostSends,
  invocations,
  memoPadEntries,
  messageRevisions,
  messages,
  senders,
  toolCalls,
} from '../../../src/store/schema/index.ts';
import { insertAlarmTask } from '../../../test/fixtures/admin-seed-data.ts';
import { seedDiscordChat, seedDiscordMessage } from '../../../test/fixtures/discord-seed.ts';
import { withDiscordSection } from '../../../test/fixtures/discord-config.ts';
import type { FixtureConfig } from '../../../test/helpers.ts';

export const DISCORD_KEYCHAIN_ENTRY = 'e2e-discord';
export const DISCORD_TOKEN = 'e2e-discord-token';
/** The channel with `at_only` and a group memory; it has messages, a run, a memo and an alarm. */
export const DISCORD_GENERAL = '1122334455667788990';
/** A quiet channel in another time zone, with nothing stored but its chat. */
export const DISCORD_RELEASES = '1122334455667788991';

export function discordFixtureRequested(): boolean {
  return process.env.E2E_DISCORD === '1';
}

/** The config side: a `discord` section next to the Telegram one the fixture already has. */
export function addDiscordSection(config: FixtureConfig): void {
  withDiscordSection(config, (section) => {
    section.token = { jar: DISCORD_KEYCHAIN_ENTRY };
    section.bucket_max_seconds = 60;
    section.bucket_bump_seconds = 5;
    section.participation = { attention_window_seconds: 120 };
    section.chats = [
      {
        id: DISCORD_GENERAL,
        timezone: 'Asia/Shanghai',
        participation: { at_only: true },
        group_memory: { enabled: true },
      },
      { id: DISCORD_RELEASES, timezone: 'Asia/Tokyo' },
    ];
  });
}

const iso = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * 60_000).toISOString();

/** Today's date where the channel is: group memory days are the chat's local days, not UTC's. */
const localDay = (timeZone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());

/** The stored side. Every time is relative to now: nothing here may turn into a fixed past or future. */
export async function seedDiscordRows(store: SqliteStore): Promise<void> {
  const orm = store.orm;
  const general = seedDiscordChat(orm, BigInt(DISCORD_GENERAL), 'general');
  seedDiscordChat(orm, BigInt(DISCORD_RELEASES), 'releases');
  const chatter: readonly {
    readonly no: bigint;
    readonly user: bigint;
    readonly name: string;
    readonly text: string;
  }[] = [
    { no: 1n, user: 912345678901234567n, name: 'Mika', text: 'Anyone seen the release notes yet?' },
    { no: 2n, user: 923456789012345678n, name: 'Jun', text: '@surowan can you summarise the changelog?' },
    { no: 3n, user: 912345678901234567n, name: 'Mika', text: 'Thanks, that helps.' },
  ];
  chatter.forEach((message, index) => {
    seedDiscordMessage(orm, general, {
      messageNo: message.no,
      userId: message.user,
      name: message.name,
      text: message.text,
      at: new Date(Date.now() - (30 - index) * 60_000),
    });
    orm
      .insert(discordMessageNumbers)
      .values({
        chatId: general.chatId,
        messageNo: message.no,
        discordMessageId: 1_200_000_000_000_000_001n + message.no,
      })
      .run();
  });

  // A completed run in the channel, so Invocations and the Overview list it beside the Telegram ones.
  const bucketId = 31_001n;
  orm
    .insert(buckets)
    .values({
      id: bucketId,
      conversationId: general.conversationId,
      state: 'completed',
      kind: 'realtime',
      firstReceivedAt: iso(20),
      deadlineAt: iso(19),
      queuedAt: iso(19),
      startedAt: iso(19),
      finishedAt: iso(18),
      errorCode: null,
      createdAt: iso(20),
      updatedAt: iso(18),
    })
    .run();
  orm
    .insert(invocations)
    .values({
      id: 31_002n,
      bucketId,
      conversationId: general.conversationId,
      state: 'completed',
      configHash: 'seed-e2e-discord-config',
      promptVersion: 7n,
      toolRegistryHash: null,
      toolRegistryJson: null,
      startedAt: iso(19),
      finishedAt: iso(18),
      completionReason: 'turn_limit_reached',
      errorCode: null,
      sendsUsed: 1n,
      toolCallsUsed: 1n,
      turnsUsed: 2n,
      sideEffectStarted: true,
      createdAt: iso(19),
    })
    .run();
  // The run's one `send`, with the delivery the counters above claim: the Sends tab lists it, and its
  // message number resolves to a Discord message id through the numbering table.
  orm
    .insert(toolCalls)
    .values({
      id: 31_005n,
      invocationId: 31_002n,
      toolCallId: 'call_e2e_discord_send',
      toolName: 'send',
      argumentsJson: JSON.stringify({ text: 'The changelog is in #releases.', reply_to_message_id: 2 }),
      resultText: 'sent',
      state: 'success',
      sideEffect: true,
      errorCode: null,
      durationMs: 40n,
      createdAt: iso(18),
      finishedAt: iso(18),
    })
    .run();
  orm
    .insert(hostSends)
    .values({
      id: 31_006n,
      toolCallId: 31_005n,
      conversationId: general.conversationId,
      kind: 'text',
      requestJson: '{}',
      state: 'success',
      messageNo: 4n,
      responseJson: '{}',
      errorCode: null,
      createdAt: iso(18),
      finishedAt: iso(18),
    })
    .run();
  orm
    .insert(discordMessageNumbers)
    .values({ chatId: general.chatId, messageNo: 4n, discordMessageId: 1_200_000_000_000_000_005n })
    .run();
  orm
    .insert(conversationContexts)
    .values({
      id: 31_003n,
      conversationId: general.conversationId,
      // No stored context messages: the head and the next sequence number agree that it is empty.
      headSeq: 1n,
      nextSeq: 1n,
      sendCountTotal: 1n,
      systemPromptHash: 'seed-e2e-discord-context',
      activeInvocationId: null,
      lastActiveAt: iso(18),
      lastGcAt: null,
      createdAt: iso(20),
      updatedAt: iso(18),
    })
    .run();
  orm
    .insert(memoPadEntries)
    .values({
      id: `mem_${'d'.repeat(32)}`,
      chatId: general.chatId,
      summary: 'Release notes are posted in #releases on Fridays',
      detail: 'Release notes are posted in #releases on Fridays; Mika keeps the changelog.',
      createdAt: iso(60),
      expiresAt: null,
      updatedAt: iso(60),
    })
    .run();
  orm
    .insert(groupMemories)
    .values({
      id: `gmem_${'d'.repeat(32)}`,
      chatId: general.chatId,
      day: localDay('Asia/Shanghai'),
      summary: 'Mika asked about the release notes; the bot summarised the changelog.',
      firstMessageId: 1n,
      lastMessageId: 3n,
      createdAt: iso(10),
    })
    .run();
  // The sleeping worker has caught up: its cursor sits at the last message the success run below covered.
  orm
    .insert(groupMemoryLanes)
    .values({
      chatId: general.chatId,
      lane: 'live',
      throughMessageId: 3n,
      state: 'idle',
      lastAttemptAt: iso(10),
      lastSuccessAt: iso(10),
      nextAttemptAt: null,
      errorCode: null,
      consecutiveFailures: 0n,
      createdAt: iso(60),
      updatedAt: iso(10),
    })
    .run();
  orm
    .insert(groupMemoryRuns)
    .values({
      chatId: general.chatId,
      lane: 'live',
      day: localDay('Asia/Shanghai'),
      firstMessageId: 1n,
      throughMessageId: 3n,
      messages: 3n,
      state: 'success',
      events: 1n,
      modelCalls: 1n,
      startedAt: iso(11),
      finishedAt: iso(10),
    })
    .run();
  insertAlarmTask(orm, {
    id: 31_004n,
    conversationId: general.conversationId,
    targetUserId: 912345678901234567n,
    targetDisplayName: 'Mika',
    summary: 'Remind Mika about the release freeze',
    scheduledAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    createdAt: iso(15),
    updatedAt: iso(15),
  });
  importDictionaryEntries(orm, [
    {
      term: 'freeze',
      definition: 'The day before a release when only fixes are merged.',
      aliases: ['code freeze'],
      scope: 'group',
      host_kind: 'discord',
      chat_id: DISCORD_GENERAL,
      enabled: true,
    },
  ]);

  // A Telegram chat that carries the very same number as the channel: a host-blind query would merge them.
  const existing = orm
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.hostKind, 'telegram'), eq(chats.hostChatId, BigInt(DISCORD_GENERAL))))
    .get();
  if (existing === undefined) {
    const at = new Date().toISOString();
    const twin = orm
      .insert(chats)
      .values({
        hostKind: 'telegram',
        hostChatId: BigInt(DISCORD_GENERAL),
        canonicalChatId: BigInt(DISCORD_GENERAL),
        type: 'group',
        title: 'general',
        updatedAt: at,
      })
      .returning({ id: chats.id })
      .get();
    const twinConversation = orm
      .insert(conversations)
      .values({ chatId: twin.id, messageThreadId: 0n, createdAt: at, updatedAt: at })
      .returning({ id: conversations.id })
      .get();
    // It has history of its own: a list that mixed the two hosts would show this row under Discord, and
    // one that filters by host shows each channel's rows and nothing of the other's.
    const sender = orm
      .insert(senders)
      .values({
        hostKind: 'telegram',
        hostSenderType: 'user',
        hostSenderId: 5_550_001n,
        displayName: 'Nora',
        username: 'nora',
        isBot: false,
        updatedAt: at,
      })
      .returning({ id: senders.id })
      .get();
    const message = orm
      .insert(messages)
      .values({
        hostKind: 'telegram',
        conversationId: twinConversation.id,
        chatId: twin.id,
        messageNo: 1n,
        visible: true,
        sentByBot: false,
        sentAt: iso(25),
        receivedAt: iso(25),
      })
      .returning({ id: messages.id })
      .get();
    const revision = orm
      .insert(messageRevisions)
      .values({
        messageId: message.id,
        revisionNo: 1n,
        senderId: sender.id,
        kind: 'text',
        text: 'Telegram twin: this line belongs to the Telegram chat, not the Discord channel',
        createdAt: iso(25),
        rawFragmentJson: '{}',
      })
      .returning({ id: messageRevisions.id })
      .get();
    orm.update(messages).set({ currentRevisionId: revision.id }).where(eq(messages.id, message.id)).run();
    orm
      .insert(buckets)
      .values({
        id: 31_011n,
        conversationId: twinConversation.id,
        state: 'completed',
        kind: 'realtime',
        firstReceivedAt: iso(24),
        deadlineAt: iso(23),
        queuedAt: iso(23),
        startedAt: iso(23),
        finishedAt: iso(22),
        errorCode: null,
        createdAt: iso(24),
        updatedAt: iso(22),
      })
      .run();
    orm
      .insert(invocations)
      .values({
        id: 31_012n,
        bucketId: 31_011n,
        conversationId: twinConversation.id,
        state: 'completed',
        configHash: 'seed-e2e-discord-twin-config',
        promptVersion: 7n,
        toolRegistryHash: null,
        toolRegistryJson: null,
        startedAt: iso(23),
        finishedAt: iso(22),
        completionReason: 'turn_limit_reached',
        errorCode: null,
        sendsUsed: 0n,
        toolCallsUsed: 0n,
        turnsUsed: 1n,
        sideEffectStarted: false,
        createdAt: iso(23),
      })
      .run();
  }
}
