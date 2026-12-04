/**
 * Discord slash commands that read or change one channel's own state: the cut
 * at the latest number, `/status`, and the self-ignore round trip through the
 * configuration file.
 */
import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { chats, conversationContextCutoffs, conversations, messages } from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  BOB_ID,
  CHANNEL_ID,
  closeConnectionFixtures,
  discordMessage,
  MESSAGE_ID,
  openChain,
} from './chain-fixtures.ts';
import { ADMIN, BOB, callbacks, lastEdit, slashCommand } from './command-fixtures.ts';
import { EPHEMERAL } from './interaction-fakes.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeConnectionFixtures();
});

describe('/cut_topic and /status on a numbered channel', () => {
  test('/cut_topic cuts at the latest number the channel has handed out, and later messages are not cut', async () => {
    const chain = await openChain();
    for (const n of [1, 2, 3]) {
      await chain.create(discordMessage({ id: MESSAGE_ID(n), content: `message ${n}` }));
    }
    await chain.interact(slashCommand({ name: 'cut_topic', user: ADMIN }));
    // Public, and worded for a command that has no message of its own.
    expect(callbacks(chain)).toEqual([expect.objectContaining({ callback: { type: 5 } })]);
    expect(lastEdit(chain)).toBe('已切掉此刻及更早的历史，并清空该话题的连续 Context。');
    const [conversation] = chain.store.orm.select().from(conversations).all();
    expect(chain.store.orm.select().from(conversationContextCutoffs).all()).toEqual([
      expect.objectContaining({ conversationId: conversation?.id, messageNo: 3n }),
    ]);

    // The next message is number 4: past the cut, so it is history again.
    await chain.create(discordMessage({ id: MESSAGE_ID(4), content: 'after the cut' }));
    const stored = chain.store.orm.select({ no: messages.messageNo }).from(messages).orderBy(messages.messageNo).all();
    expect(stored.map((row) => row.no)).toEqual([1n, 2n, 3n, 4n]);
    expect(chain.store.orm.select().from(conversationContextCutoffs).all()[0]?.messageNo).toBe(3n);
  });

  test('/cut_topic in a channel that has stored nothing yet cuts nothing and still answers', async () => {
    const chain = await openChain();
    await chain.interact(slashCommand({ name: 'cut_topic', user: ADMIN }));
    expect(lastEdit(chain)).toContain('已切掉此刻及更早的历史');
    expect(chain.store.orm.select().from(conversationContextCutoffs).all()).toEqual([]);
  });

  test('/status reads the Discord channel own state, not another host row that shares its native id', async () => {
    const chain = await openChain();
    await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'hello' }));
    const [discordChat] = chain.store.orm.select().from(chats).where(eq(chats.hostKind, 'discord')).all();
    const [conversation] = chain.store.orm.select().from(conversations).all();
    if (discordChat === undefined || conversation === undefined) {
      throw new Error('the message did not create its chat');
    }
    // A Telegram chat that happens to carry the same native id, with a Context of its own.
    const stamp = new Date().toISOString();
    chain.store.db.exec(`
      INSERT INTO chats (id, host_kind, host_chat_id, canonical_chat_id, type, title, updated_at)
        VALUES (900, 'telegram', ${CHANNEL_ID}, ${CHANNEL_ID}, 'group', 'Same id', '${stamp}');
      INSERT INTO conversations (id, chat_id, message_thread_id, created_at, updated_at)
        VALUES (910, 900, 0, '${stamp}', '${stamp}');
      INSERT INTO conversation_contexts (conversation_id, system_prompt_hash, last_active_at, created_at, updated_at)
        VALUES (910, 'tg', '${stamp}', '${stamp}', '${stamp}');
    `);
    await chain.interact(slashCommand({ name: 'status', user: BOB }));
    // Discord has no Context yet: the Telegram row must not be read in its place.
    expect(lastEdit(chain)).toContain('Context: 尚未建立');

    chain.store.db.exec(`
      INSERT INTO conversation_contexts (conversation_id, system_prompt_hash, last_active_at, created_at, updated_at)
        VALUES (${conversation.id}, 'dc', '${stamp}', '${stamp}', '${stamp}');
    `);
    await chain.interact(slashCommand({ name: 'status', user: BOB }));
    const status = lastEdit(chain);
    expect(status).not.toContain('尚未建立');
    expect(status.match(/^Context /gm)).toHaveLength(1);
    // The ledger it reports is Discord's own.
    expect(status).toContain('本群今日 token 用量: 0');
  });

  test('/status names the explicit-only mode of the channel', async () => {
    const chain = await openChain({
      config: (config) => {
        config.discord.participation = { at_only: true };
      },
    });
    await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'hello' }));
    await chain.interact(slashCommand({ name: 'status', user: BOB }));
    expect(lastEdit(chain)).toContain('参与模式：仅 @Bot 唤起');
  });
});

describe('self-ignore writes the Discord section', () => {
  test('/ignoreme and /unignoreme round-trip exact string ids through the file and the running configuration', async () => {
    const chain = await openChain();
    await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'before' }));

    await chain.interact(slashCommand({ name: 'ignoreme', user: { id: ALICE_ID } }));
    expect(callbacks(chain).at(-1)?.callback).toEqual({ type: 5, data: { flags: EPHEMERAL } });
    expect(lastEdit(chain)).toContain('已忽略你在本 Chat 的消息');
    // The id is written as the string it is, never through a number.
    const written = JSON.parse(await readFile(chain.configPath, 'utf8')) as {
      discord: { chats: { id: string; ignored_user_ids?: string[] }[] };
    };
    expect(written.discord.chats[0]).toMatchObject({ id: CHANNEL_ID, ignored_user_ids: [ALICE_ID] });
    // And it is live: the running copy matches and the next message of that member is dropped.
    expect(chain.configStore.current().config.discord.chats[0]?.ignored_user_ids).toEqual([ALICE_ID]);
    await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'ignored now' }));
    await chain.create(
      discordMessage({ id: MESSAGE_ID(3), content: 'bob talks', author: { id: BOB_ID, username: 'bob' } }),
    );
    expect(chain.store.orm.select({ no: messages.messageNo }).from(messages).orderBy(messages.messageNo).all()).toEqual(
      [{ no: 1n }, { no: 2n }],
    );

    await chain.interact(slashCommand({ name: 'unignoreme', user: { id: ALICE_ID } }));
    expect(lastEdit(chain)).toContain('已恢复接收');
    expect(chain.configStore.current().config.discord.chats[0]?.ignored_user_ids).toEqual([]);
    await chain.create(discordMessage({ id: MESSAGE_ID(4), content: 'back again' }));
    expect(chain.store.orm.select().from(messages).all()).toHaveLength(3);
  });
});
