/**
 * The MCP cutover across hosts.
 *
 * A configured Chat id is only unique inside its host, so the cutover names
 * every affected Chat together with its host and looks its Conversations up
 * there. A changed server therefore stops a Discord Chat bound to it exactly as
 * it stops a Telegram one, and a Discord Chat bound to another server keeps
 * running.
 */
import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { affectedMcpChats } from '../../src/capabilities/mcp/bindings.ts';
import { ConversationContextStore } from '../../src/context/store/index.ts';
import { chats, conversations, invocations } from '../../src/store/schema/index.ts';
import { seedChat } from '../memo/fixtures.ts';
import { CHAT_A, fixture, queueInvocation, seedContext, withChangedAlpha } from '../cut/mcp-cutover/shared.ts';
import { SECOND_CHANNEL_ID } from '../config/discord-fixtures.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';

/** A Discord channel Chat with its Conversation, as ingestion would have created it. */
function seedDiscordChat(store: Awaited<ReturnType<typeof fixture>>['store'], channelId: string) {
  const stamp = new Date().toISOString();
  const chat = store.orm
    .insert(chats)
    .values({
      hostKind: 'discord',
      hostChatId: BigInt(channelId),
      canonicalChatId: BigInt(channelId),
      type: 'group',
      updatedAt: stamp,
    })
    .returning({ id: chats.id })
    .get();
  const conversation = store.orm
    .insert(conversations)
    .values({ chatId: chat.id, createdAt: stamp, updatedAt: stamp })
    .returning({ id: conversations.id })
    .get();
  return { chatId: chat.id, conversationId: conversation.id };
}

const stateOf = (f: Awaited<ReturnType<typeof fixture>>, invocationId: bigint) =>
  f.store.orm.select().from(invocations).where(eq(invocations.id, invocationId)).get();

test('the affected Chats are named with their host', async () => {
  const f = await fixture();
  const previous = structuredClone(f.configStore.current().config);
  previous.discord.chats = [{ id: TEST_DISCORD_CHANNEL_ID, instructions: '', mcp: [{ server: 'alpha' }] }];
  const next = withChangedAlpha(previous);

  expect(affectedMcpChats(previous, next)).toEqual([
    { host: 'telegram', id: CHAT_A },
    { host: 'discord', id: TEST_DISCORD_CHANNEL_ID },
  ]);
});

test('a changed server stops the Discord Chat bound to it and rebuilds its Context, and only that one', async () => {
  const f = await fixture();
  const telegramChat = seedChat(f.store, BigInt(CHAT_A));
  const bound = seedDiscordChat(f.store, TEST_DISCORD_CHANNEL_ID);
  const unbound = seedDiscordChat(f.store, SECOND_CHANNEL_ID);
  // Both Discord Chats exist in the configuration before the change that affects one of them.
  const withDiscord = structuredClone(f.configStore.current().config);
  withDiscord.discord.chats = [
    { id: TEST_DISCORD_CHANNEL_ID, instructions: '', mcp: [{ server: 'alpha' }] },
    { id: SECOND_CHANNEL_ID, instructions: '', mcp: [{ server: 'beta' }] },
  ];
  expect((await f.apply(withDiscord)).affectedChats).toEqual([]);
  const seededBound = seedContext(f.store, bound.conversationId, 'bound transcript');
  const seededUnbound = seedContext(f.store, unbound.conversationId, 'unbound transcript');
  const injectedAt = new Date(Date.now() - 60_000).toISOString();
  const telegramRun = queueInvocation(f.store, telegramChat.conversationId, injectedAt);
  const boundRun = queueInvocation(f.store, bound.conversationId, injectedAt);
  const unboundRun = queueInvocation(f.store, unbound.conversationId, injectedAt);
  f.scheduler.start();
  await f.whenStarted(3);

  const result = await f.apply(withChangedAlpha(f.configStore.current().config));

  expect(result).toMatchObject({ stoppedInvocations: 2, settled: true });
  expect(result.affectedChats).toEqual([CHAT_A, TEST_DISCORD_CHANNEL_ID]);
  // Both runs bound to alpha were stopped for the config change, on their own host.
  expect(stateOf(f, telegramRun)).toMatchObject({ state: 'aborted', abortCause: 'mcp_config_changed' });
  expect(stateOf(f, boundRun)).toMatchObject({ state: 'aborted', abortCause: 'mcp_config_changed' });
  // The Discord Chat bound to beta never noticed.
  expect(stateOf(f, unboundRun)?.state).toBe('running');
  // The bound Chat's Context was rebuilt on a new generation; the other kept its own.
  const contexts = new ConversationContextStore(f.store);
  expect(contexts.header(bound.conversationId)?.generation).toBe(seededBound.generation + 1n);
  expect(contexts.header(unbound.conversationId)?.generation).toBe(seededUnbound.generation);
  expect(f.forgotten).toContain(bound.conversationId);
  expect(f.forgotten).not.toContain(unbound.conversationId);
  // And the stopped run continues on the rebuilt Context.
  const resumed = f.store.orm.select().from(invocations).where(eq(invocations.resumedFromInvocationId, boundRun)).get();
  expect(resumed?.conversationId).toBe(bound.conversationId);
});
