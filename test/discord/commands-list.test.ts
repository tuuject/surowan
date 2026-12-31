/**
 * The command list: what `/help` offers on Discord, what is registered with
 * Discord after each connection, and the commands the host does not have.
 */
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { TEST_DISCORD_ADMIN_ID } from '../fixtures/discord-config.ts';
import { CHANNEL_ID, closeConnectionFixtures, OTHER_CHANNEL_ID, openChain } from './chain-fixtures.ts';
import { ADMIN, BOB, lastEdit, listed, slashCommand } from './command-fixtures.ts';
import { APPLICATION_ID } from './connection-fixtures.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeConnectionFixtures();
});

describe('the command list', () => {
  test('/help never offers /ask or /allowlist, and tells an administrator from a member', async () => {
    const chain = await openChain();
    await chain.interact(slashCommand({ name: 'help', user: ADMIN }));
    const admin = listed(lastEdit(chain));
    expect(admin).toEqual([
      'help',
      'status',
      'whoami',
      'ignoreme',
      'unignoreme',
      'pause',
      'resume',
      'model',
      'effort',
      'cut_topic',
      'rebuild_context',
      'ignorethem',
      'unignorethem',
    ]);
    expect(admin).not.toContain('ask');
    expect(admin).not.toContain('allowlist');

    await chain.interact(slashCommand({ name: 'help', user: BOB }));
    expect(listed(lastEdit(chain))).toEqual(['help', 'status', 'whoami', 'ignoreme', 'unignoreme']);
    // The identity command is worded for Discord, not Telegram.
    expect(lastEdit(chain)).toContain('/whoami — 查看你的 Discord 用户 ID');
    expect(lastEdit(chain)).not.toContain('Telegram');
  });

  test('the commands registered with Discord are the catalog without /ask and /allowlist, guild-only, with one optional string option on /model and /effort and a required member on /ignorethem and /unignorethem', async () => {
    const chain = await openChain();
    await vi.waitFor(() => expect(chain.rest.registered).toHaveLength(1));
    const [registration] = chain.rest.registered;
    expect(registration?.applicationId).toBe(APPLICATION_ID);
    const commands = registration?.commands ?? [];
    expect(commands.map((command) => command.name)).toEqual([
      'help',
      'pause',
      'resume',
      'status',
      'model',
      'effort',
      'cut_topic',
      'rebuild_context',
      'whoami',
      'ignoreme',
      'unignoreme',
      'ignorethem',
      'unignorethem',
    ]);
    for (const command of commands) {
      // Chat input commands that work in a server and nowhere else.
      expect(command).toMatchObject({ type: 1, contexts: [0], integration_types: [0] });
      expect(command.description.length).toBeGreaterThan(0);
      expect(command.description.length).toBeLessThanOrEqual(100);
      expect(command.name).toMatch(/^[a-z0-9_-]{1,32}$/);
    }
    for (const command of commands) {
      const takesArgument = command.name === 'model' || command.name === 'effort';
      const takesMember = command.name === 'ignorethem' || command.name === 'unignorethem';
      expect(command.options ?? [], command.name).toHaveLength(takesArgument || takesMember ? 1 : 0);
      if (takesMember) {
        expect(command.options?.[0]).toMatchObject({ type: 6, name: 'member', required: true });
      }
      if (takesArgument) {
        expect(command.options?.[0]).toMatchObject({ type: 3, name: 'value', required: false });
      }
    }
    // Administrator commands are marked in the list the way Telegram's menu marks them. A server has one list for
    // all its channels, so the command a channel can open to members only claims what its default is.
    expect(commands.find((command) => command.name === 'resume')?.description).toContain('（仅管理员）');
    expect(commands.find((command) => command.name === 'pause')?.description).toContain('（默认仅管理员）');
    expect(commands.find((command) => command.name === 'whoami')?.description).toBe('查看你的 Discord 用户 ID');
  });

  test('a registration that fails does not take the connection down', async () => {
    const chain = await openChain({
      transport: { registerCommands: () => Promise.reject(new Error('Missing Access')) },
    });
    await vi.waitFor(() => expect(chain.logged('discord_commands_register_failed')).toHaveLength(1));
    expect(chain.status().status).toBe('connected');
    // The connection still answers commands the application did register earlier.
    await chain.interact(slashCommand({ name: 'whoami', user: ADMIN }));
    expect(lastEdit(chain)).toBe(TEST_DISCORD_ADMIN_ID);
  });

  test('a new token registers the commands again, under the new connection', async () => {
    const chain = await openChain();
    await vi.waitFor(() => expect(chain.rest.registered).toHaveLength(1));
    chain.manager.applyToken({ kind: 'token', token: 'a-second-bot-token' });
    await vi.waitFor(() => expect(chain.rest.registered).toHaveLength(2));
  });

  test('a command that this host does not have never reaches the config writer, whoever asks', async () => {
    const chain = await openChain();
    const before = await readFile(chain.configPath, 'utf8');
    const reply = await chain.commands.run(
      { name: 'allowlist' },
      { hostKind: 'discord', hostChatId: BigInt(OTHER_CHANNEL_ID) },
      { id: BigInt(TEST_DISCORD_ADMIN_ID), name: 'Admin', username: 'admin' },
    );
    expect(reply).toBe('该命令在当前平台不可用。');
    expect(await readFile(chain.configPath, 'utf8')).toBe(before);
    expect(chain.configStore.current().config.discord.chats.map((chat) => chat.id)).toEqual([CHANNEL_ID]);
  });
});
