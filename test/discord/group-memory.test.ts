/**
 * Group memory on Discord: the recall tools read the Chat's own numbering, the
 * member token is the user Snowflake, and the sleeping worker consolidates a
 * finished day of a Discord channel into events that cite those numbers.
 */
import { type FauxResponseFactory, fauxAssistantMessage } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { SleepingService } from '../../src/context/group-memory/sleeping.ts';
import { GroupMemoryStore } from '../../src/context/group-memory/store.ts';
import {
  createGroupMemoryReadTools,
  groupMemoryReadToolDefinitions,
} from '../../src/context/group-memory/tools/index.ts';
import { InvocationContextState } from '../../src/platform/invocation-context.ts';
import { groupMemories, groupMemoryRuns, modelCalls, senders } from '../../src/store/schema/index.ts';
import { auditRows, runTool, toolNamed } from '../memo/fixtures.ts';
import { ALICE_ID, BOB_ID, closeConnectionFixtures } from './chain-fixtures.ts';
import { openMemoryChain, type Spoken } from './memory-fixtures.ts';

afterEach(closeConnectionFixtures);

/** Five messages in one channel: Alice, Bob, Alice, Bob, Alice. Numbers 1 to 5, none missing. */
function conversation(): Spoken[] {
  const base = Date.now() - 60_000;
  return (['alice', 'bob', 'alice', 'bob', 'alice'] as const).map((who, index) => ({
    who,
    text: `${who} line ${index + 1}`,
    at: new Date(base + index * 1_000),
  }));
}

/**
 * Group memory on for the channel, and `at_only` so the talk never opens a batch: a channel with a
 * live batch is busy and its live lane waits, and the worker consolidates quiet Chats.
 */
const ENABLED = {
  config: (config: {
    discord: {
      participation?: { at_only?: boolean };
      chats: { group_memory?: { enabled: boolean; idle_minutes?: number } }[];
    };
  }) => {
    config.discord.participation = { at_only: true };
    // The background worker calls the tool model, which here is the faux agent model without thinking.
    (config as { tool_model?: unknown }).tool_model = {
      provider: 'agent',
      model: 'agent-model',
      thinking_level: 'off',
    };
    const chat = config.discord.chats[0];
    if (chat !== undefined) {
      chat.group_memory = { enabled: true, idle_minutes: 30 };
    }
  },
};

test('read_group_messages replays a contiguous range of the channel numbering', async () => {
  const memory = await openMemoryChain(conversation());
  const invocationId = memory.invocation();
  const tools = createGroupMemoryReadTools(memory.readEnvironment(invocationId));
  // Every Discord Chat has the two raw readers from its first message, switch or not.
  expect(tools.map((tool) => tool.name)).toEqual(['read_group_messages', 'search_member_messages']);

  const read = await runTool(toolNamed(tools, 'read_group_messages'), 'call-read', {
    first_message_id: 2,
    last_message_id: 4,
  });
  expect(read.details).toEqual({ count: 3 });
  expect(read.text).toContain('<untrusted_group_messages first_message_id="2" last_message_id="4">');
  const headers = [...read.text.matchAll(/^\[(\d+) \S+ uid:(\d+)\] (\w+) @\w+$/gm)].map((match) => match.slice(1));
  expect(headers).toEqual([
    ['2', BOB_ID, 'Bob'],
    ['3', ALICE_ID, 'Alice'],
    ['4', BOB_ID, 'Bob'],
  ]);
  // The ends are inclusive and nothing outside the range leaks in.
  expect(read.text).toContain('bob line 2');
  expect(read.text).toContain('alice line 3');
  expect(read.text).toContain('bob line 4');
  expect(read.text).not.toContain('alice line 1');
  expect(read.text).not.toContain('alice line 5');
  expect(auditRows(memory.chain.store, invocationId)).toEqual([
    { toolCallId: 'call-read', toolName: 'read_group_messages', state: 'success', errorCode: null },
  ]);
  await memory.chain.closeChain();
});

test('search_member_messages finds a Discord member by uid:<Snowflake> and nobody else', async () => {
  const memory = await openMemoryChain(conversation());
  const { store } = memory.chain;
  // A Telegram account whose number equals a Discord user id it never had in this Chat: the same
  // digits on another host are another person.
  const GHOST = '987654321098765099';
  store.orm
    .insert(senders)
    .values({
      hostKind: 'telegram',
      hostSenderType: 'user',
      hostSenderId: BigInt(GHOST),
      displayName: 'Telegram ghost',
      isBot: false,
      updatedAt: new Date().toISOString(),
    })
    .run();
  const invocationId = memory.invocation();
  const search = toolNamed(createGroupMemoryReadTools(memory.readEnvironment(invocationId)), 'search_member_messages');

  const bob = await runTool(search, 'call-bob', { member: `uid:${BOB_ID}` });
  expect(bob.details).toEqual({ count: 2 });
  // Newest first, Bob's lines only, each with the token a message header shows.
  expect([...bob.text.matchAll(/^\[(\d+) \S+ uid:(\d+)\] Bob @bob$/gm)].map((match) => match.slice(1))).toEqual([
    ['4', BOB_ID],
    ['2', BOB_ID],
  ]);
  expect(bob.text).not.toContain('alice line');

  const alice = await runTool(search, 'call-alice', { member: `uid:${ALICE_ID}`, keywords: ['line 3'] });
  expect(alice.details).toEqual({ count: 1 });
  expect(alice.text).toContain('alice line 3');

  const ghost = await runTool(search, 'call-ghost', { member: `uid:${GHOST}` });
  expect(ghost.details).toEqual({ count: 0 });
  expect(ghost.text).toContain(`No member "uid:${GHOST}" is part of this Chat`);
  expect(ghost.text).not.toContain('Telegram ghost');

  // A token past the int64 range is not a member token at all, and the answer names the Discord form.
  const huge = await runTool(search, 'call-huge', { member: 'uid:9223372036854775808' });
  expect(huge.text).toContain('is not a member token for this Chat');
  expect(huge.text).toContain('`uid:<n>`');

  expect(auditRows(store, invocationId).map((row) => [row.toolCallId, row.state, row.errorCode])).toEqual([
    ['call-bob', 'success', null],
    ['call-alice', 'success', null],
    ['call-ghost', 'success', null],
    ['call-huge', 'success', null],
  ]);
  await memory.chain.closeChain();
});

test('an ignored Discord member is refused by the string id the file lists', async () => {
  const memory = await openMemoryChain(conversation(), {
    config: (config) => {
      const chat = config.discord.chats[0];
      if (chat !== undefined) {
        chat.ignored_user_ids = [BOB_ID];
      }
    },
  });
  const invocationId = memory.invocation();
  const search = toolNamed(createGroupMemoryReadTools(memory.readEnvironment(invocationId)), 'search_member_messages');
  const refused = await runTool(search, 'call-ignored', { member: `uid:${BOB_ID}` });
  expect(refused.details).toEqual({ count: 0 });
  expect(refused.text).toContain('ignore list');
  expect(refused.text).not.toContain('bob line');
  await memory.chain.closeChain();
});

/** Message numbers a consolidation prompt showed the model. */
const shownIds = (prompt: string): number[] => [...prompt.matchAll(/^\[(\d+)/gm)].map((match) => Number(match[1]));

test('a finished day of a Discord channel is consolidated into events that cite its numbers, then found by search', async () => {
  // One day's conversation, long gone by the time the worker looks. The channel was already
  // configured with group memory on when its first message arrived, so every message is new to the lane.
  const day = new Date('2026-10-01T10:00:00.000Z');
  const script: Spoken[] = ['hello', 'planning the trip', 'booking the train', 'packing list', 'good night'].map(
    (text, index) => ({ who: index % 2 === 0 ? 'alice' : 'bob', text, at: new Date(day.getTime() + index * 60_000) }),
  );
  const memory = await openMemoryChain(script, ENABLED);
  const { chain } = memory;
  const worker = new SleepingService({
    store: chain.store,
    configStore: chain.configStore,
    secrets: chain.secrets,
    isHostReady: () => true,
  });
  expect(new GroupMemoryStore(chain.store.orm).lane(memory.chatId, 'live')?.throughMessageId).toBe(0n);

  // The model cites the middle of what it was shown: the greeting and the goodnight are noise.
  const prompts: string[] = [];
  const summarize: FauxResponseFactory = (context) => {
    const user = context.messages.find((message) => message.role === 'user');
    const text = typeof user?.content === 'string' ? user.content : '';
    prompts.push(text);
    const ids = shownIds(text);
    return fauxAssistantMessage(
      JSON.stringify({
        events: [{ summary: 'planned the trip', first_message_id: ids[1], last_message_id: ids[ids.length - 2] }],
      }),
    );
  };
  chain.faux.setResponses([summarize]);
  expect(await worker.tick(new Date('2026-10-02T12:00:00.000Z'))).toBe(1);

  // The model saw the channel's own numbers, with the user Snowflake as the member token, and it was
  // told it works for a Discord bot, not a Telegram one. The instructions head the one user message.
  const prompt = prompts[0] ?? '';
  const instructions = prompt.split('\n\nChat-local day:')[0] ?? '';
  expect(shownIds(prompt)).toEqual([1, 2, 3, 4, 5]);
  expect(prompt).toContain(`uid:${BOB_ID}`);
  expect(instructions).toContain('long-term group memory of a Discord bot');
  // Discord's ids are the channel's own numbers, the first thing in a header: the model is told so, and not to take the uid.
  expect(instructions).toContain(
    'range of channel message numbers (the leading number of each message header, never the uid) it covers',
  );
  expect(instructions).not.toContain('Discord message ids');
  expect(instructions).not.toContain('Telegram');

  // Persisted: one event citing numbers 2 to 4, committed together with the lane and the run audit.
  expect(chain.store.orm.select().from(groupMemories).all()).toEqual([
    expect.objectContaining({
      chatId: memory.chatId,
      day: '2026-10-01',
      summary: 'planned the trip',
      firstMessageId: 2n,
      lastMessageId: 4n,
    }),
  ]);
  expect(new GroupMemoryStore(chain.store.orm).lane(memory.chatId, 'live')?.throughMessageId).toBe(5n);
  expect(chain.store.orm.select().from(groupMemoryRuns).all()).toEqual([
    expect.objectContaining({ chatId: memory.chatId, state: 'success', messages: 5n, events: 1n, modelCalls: 1n }),
  ]);
  expect(chain.store.orm.select().from(modelCalls).where(eq(modelCalls.state, 'success')).all()).toHaveLength(1);

  // The search tool is mounted because this Chat's switch is on, and it finds the event by its range.
  const invocationId = memory.invocation();
  const tools = createGroupMemoryReadTools(memory.readEnvironment(invocationId));
  expect(tools.map((tool) => tool.name)).toEqual([
    'search_group_memory',
    'read_group_messages',
    'search_member_messages',
  ]);
  const found = await runTool(toolNamed(tools, 'search_group_memory'), 'call-search', { keywords: ['trip'] });
  expect(found.text).toContain('[2026-10-01; messages 2-4]: planned the trip');
  const replay = await runTool(toolNamed(tools, 'read_group_messages'), 'call-replay', {
    first_message_id: 2,
    last_message_id: 4,
  });
  expect(replay.text).toContain('planning the trip');
  expect(replay.text).toContain('packing list');
  expect(replay.text).not.toContain('good night');
  await chain.closeChain();
});

test('the group-memory tools word the platform as the host they run on', async () => {
  const memory = await openMemoryChain(conversation(), ENABLED);
  const invocationId = memory.invocation();
  const discord = groupMemoryReadToolDefinitions(memory.readEnvironment(invocationId));
  expect(toolNamed(discord, 'search_group_memory').description).toContain(
    'Each result carries the channel message-number range (the leading numbers of the message headers, never the uid) of the original discussion.',
  );
  for (const tool of discord) {
    expect(tool.description).not.toContain('Telegram');
  }

  // The same tools for a Telegram Chat read exactly as they always did.
  const telegram = groupMemoryReadToolDefinitions({
    ...memory.readEnvironment(invocationId),
    context: new InvocationContextState({
      invocationId,
      conversationId: memory.conversationId,
      hostKind: 'telegram',
      language: 'zh-CN',
      hostChatId: -100123n,
      internalChatId: memory.chatId,
      threadId: 0n,
      completion: null,
    }),
  });
  expect(toolNamed(telegram, 'search_group_memory').description).toContain(
    'Each result carries the Telegram message-id range of the original discussion.',
  );
  await memory.chain.closeChain();
});
