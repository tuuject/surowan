/**
 * Who may run which Discord slash command: the checks that happen before a
 * command is acknowledged. Every refusal is one private message, runs nothing
 * and stores nothing for a channel the bot was not told about.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { IGNORED_HELP_HINT } from '../../src/orchestration/bot-commands/help.ts';
import { chatPause, chats } from '../../src/store/schema/index.ts';
import { TEST_DISCORD_ADMIN_ID } from '../fixtures/discord-config.ts';
import { ALICE_ID, closeConnectionFixtures, OTHER_CHANNEL_ID, openChain } from './chain-fixtures.ts';
import { ADMIN, BOB, callbacks, DENIED, edits, lastEdit, listed, slashCommand } from './command-fixtures.ts';
import { EPHEMERAL } from './interaction-fakes.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeConnectionFixtures();
});

describe('who may run what', () => {
  test('a non-admin is refused privately and the command never runs', async () => {
    const chain = await openChain();
    await chain.interact(slashCommand({ name: 'pause', user: BOB, token: 'tok-denied' }));
    // One callback, no deferral and no edit: a refusal is a single private message.
    expect(chain.rest.interactions).toEqual([
      {
        kind: 'respond',
        interactionId: expect.any(String),
        token: 'tok-denied',
        callback: { type: 4, data: { content: DENIED, flags: EPHEMERAL, allowed_mentions: { parse: [] } } },
      },
    ]);
    expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
    // Nothing was stored for a channel the bot only heard a refused command in.
    expect(chain.store.orm.select().from(chats).all()).toEqual([]);
  });

  test('a member pauses a channel that opened /pause in public, and is still refused /resume', async () => {
    const chain = await openChain({
      config: (config) => {
        for (const channel of config.discord.chats) {
          channel.pause_by_members = true;
        }
      },
    });
    await chain.interact(slashCommand({ name: 'pause', user: BOB }));
    // Deferred without the ephemeral flag: the pause concerns the whole channel.
    expect(callbacks(chain)[0]?.callback).toEqual({ type: 5 });
    expect(lastEdit(chain)).toBe('已暂停本群互动，本 Bot 的管理员发送 /resume 可恢复。');
    expect(chain.store.orm.select().from(chatPause).all()).toHaveLength(1);

    await chain.interact(slashCommand({ name: 'resume', user: BOB }));
    expect(callbacks(chain)[1]?.callback).toMatchObject({ type: 4, data: { content: DENIED, flags: EPHEMERAL } });
    expect(chain.store.orm.select().from(chatPause).all()).toHaveLength(1);

    await chain.interact(slashCommand({ name: 'help', user: BOB }));
    expect(listed(lastEdit(chain))).toContain('pause');
    expect(listed(lastEdit(chain))).not.toContain('resume');
  });

  test('the administrator list is read as exact string ids', async () => {
    const chain = await openChain({
      config: (config) => {
        // Two ids one apart, both above 2^53: only exact string comparison tells them apart.
        config.discord.admins = ['987654321098765433'];
      },
    });
    await chain.interact(slashCommand({ name: 'pause', user: { id: '987654321098765432' } }));
    expect(callbacks(chain)[0]?.callback).toMatchObject({ type: 4, data: { content: DENIED } });
    await chain.interact(slashCommand({ name: 'pause', user: { id: '987654321098765433' } }));
    expect(chain.store.orm.select().from(chatPause).all()).toHaveLength(1);
  });

  test('a channel that is not configured is refused privately and nothing is stored', async () => {
    const chain = await openChain();
    await chain.interact(slashCommand({ name: 'pause', user: ADMIN, channelId: OTHER_CHANNEL_ID }));
    expect(callbacks(chain)).toEqual([
      expect.objectContaining({
        callback: { type: 4, data: expect.objectContaining({ content: '此频道未启用。', flags: EPHEMERAL }) },
      }),
    ]);
    expect(edits(chain)).toEqual([]);
    expect(chain.store.orm.select().from(chats).all()).toEqual([]);
    expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
  });

  test('a command outside any server is refused privately', async () => {
    const chain = await openChain();
    await chain.interact(slashCommand({ name: 'whoami', user: ADMIN, guildId: null }));
    expect(callbacks(chain)).toEqual([
      expect.objectContaining({
        callback: {
          type: 4,
          data: expect.objectContaining({ content: '该命令只能在服务器频道中使用。', flags: EPHEMERAL }),
        },
      }),
    ]);
    expect(edits(chain)).toEqual([]);
  });

  test('an ignored member is refused every command but the passthrough ones', async () => {
    const chain = await openChain({
      config: (config) => {
        const channel = config.discord.chats[0];
        if (channel === undefined) {
          throw new Error('the fixture has a channel');
        }
        channel.ignored_user_ids = [ALICE_ID, TEST_DISCORD_ADMIN_ID];
      },
    });
    // Not even an administrator gets past the ignore list.
    await chain.interact(slashCommand({ name: 'pause', user: ADMIN }));
    await chain.interact(slashCommand({ name: 'status', user: { id: ALICE_ID } }));
    const refusals = callbacks(chain);
    expect(refusals).toHaveLength(2);
    for (const refusal of refusals) {
      expect(refusal.callback).toEqual({
        type: 4,
        data: { content: IGNORED_HELP_HINT, flags: EPHEMERAL, allowed_mentions: { parse: [] } },
      });
    }
    expect(edits(chain)).toEqual([]);
    expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);

    // `/help` still runs for them, and lists only what they can use.
    await chain.interact(slashCommand({ name: 'help', user: { id: ALICE_ID } }));
    expect(listed(lastEdit(chain))).toEqual(['help', 'ignoreme', 'unignoreme']);
    expect(lastEdit(chain)).toContain(IGNORED_HELP_HINT);
  });
});
