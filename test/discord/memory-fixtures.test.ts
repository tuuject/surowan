/**
 * The stored Discord conversation the memory tests run against is the Discord
 * one, however many other chats and conversations the store holds: a native chat
 * id is only unique within its host, and a chat can hold more than one
 * conversation row.
 */
import { afterEach, expect, test } from 'vitest';
import { chats, conversations } from '../../src/store/schema/index.ts';
import { CHANNEL_ID, closeConnectionFixtures } from './chain-fixtures.ts';
import { openMemoryChain } from './memory-fixtures.ts';

afterEach(closeConnectionFixtures);

test('the fixture names the Discord chat and its own conversation among rows of other hosts and threads', async () => {
  const now = new Date().toISOString();
  const memory = await openMemoryChain([{ who: 'alice', text: 'hello', at: new Date() }], {}, (chain) => {
    // A Telegram chat that happens to carry the same native number, stored first, with a thread of its own.
    const telegram = chain.store.orm
      .insert(chats)
      .values({
        hostKind: 'telegram',
        hostChatId: BigInt(CHANNEL_ID),
        canonicalChatId: BigInt(CHANNEL_ID),
        type: 'supergroup',
        updatedAt: now,
      })
      .returning({ id: chats.id })
      .get().id;
    for (const messageThreadId of [7n, 0n]) {
      chain.store.orm
        .insert(conversations)
        .values({ chatId: telegram, messageThreadId, createdAt: now, updatedAt: now })
        .run();
    }
  });

  const [discord] = memory.chain.store.orm
    .select()
    .from(chats)
    .all()
    .filter((chat) => chat.hostKind === 'discord');
  const conversation = memory.chain.store.orm
    .select()
    .from(conversations)
    .all()
    .find((row) => row.id === memory.conversationId);
  expect(memory.chatId).toBe(discord?.id);
  expect(conversation).toMatchObject({ chatId: discord?.id, messageThreadId: 0n });
  expect(memory.context(memory.invocation())).toMatchObject({ hostKind: 'discord', internalChatId: discord?.id });
  await memory.chain.closeChain();
});
