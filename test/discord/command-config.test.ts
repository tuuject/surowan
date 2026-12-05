/**
 * The configuration writes bot commands make, for a Discord channel: `/model`,
 * `/effort`, `/ignoreme` and `/unignoreme` edit `discord.chats[<id>]` with the
 * ids exactly as Discord spells them (strings, above 2^53), hot-apply through
 * the real reloader, and leave the Telegram section byte-for-byte alone.
 * Telegram's own writes keep their numeric shape.
 */
import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { CONFIG_FAILED_REPLY } from '../../src/orchestration/bot-commands/config.ts';
import type { CommandSender } from '../../src/orchestration/bot-commands/index.ts';
import { CHAT_ID, customProvider, logEvents, SECOND_MODEL, setup } from '../config/reload-fixtures.ts';
import { TEST_DISCORD_ADMIN_ID, TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import type { FixtureConfig } from '../helpers.ts';

const CHANNEL = { hostKind: 'discord', hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID) } as const;
const SECOND_CHANNEL_ID = '1122334455667788991';
const DISCORD_ADMIN: CommandSender = { id: BigInt(TEST_DISCORD_ADMIN_ID), name: 'Admin', username: 'admin' };
/** Two ids one apart above 2^53: a float round trip would turn them into the same number. */
const MEMBER_ID = '987654321098765001';
const NEIGHBOUR_ID = '987654321098765002';
const MEMBER: CommandSender = { id: BigInt(MEMBER_ID), name: 'Member', username: 'member' };

/** Both hosts configured: a Telegram chat and two Discord channels, one with a neighbour already ignored. */
const bothHosts = {
  transform: (config: FixtureConfig) => {
    config.discord = {
      process_bot_messages: false,
      bucket_window_seconds: 15,
      admins: [TEST_DISCORD_ADMIN_ID],
      chats: [
        { id: TEST_DISCORD_CHANNEL_ID, ignored_user_ids: [NEIGHBOUR_ID] },
        { id: SECOND_CHANNEL_ID, ignored_user_ids: [MEMBER_ID] },
      ],
    };
  },
};

test('/ignoreme and /unignoreme write the member as a string into their own channel only', async () => {
  const fixture = await setup(bothHosts);
  try {
    const telegramBefore = JSON.stringify(fixture.file().telegram);
    const reply = await fixture.commands.run({ name: 'ignoreme' }, CHANNEL, MEMBER);
    expect(reply).toContain('已忽略你在本 Chat 的消息');

    const file = (await loadConfig(fixture.configPath)).fileConfig;
    // Order kept, neighbour kept, the member appended as the exact string.
    expect(file.discord?.chats[0]?.ignored_user_ids).toEqual([NEIGHBOUR_ID, MEMBER_ID]);
    // The other channel, and the whole Telegram section, are untouched.
    expect(file.discord?.chats[1]?.ignored_user_ids).toEqual([MEMBER_ID]);
    expect(JSON.stringify(file.telegram)).toBe(telegramBefore);
    expect(fixture.configStore.current().config.discord.chats[0]?.ignored_user_ids).toEqual([NEIGHBOUR_ID, MEMBER_ID]);
    // The apply reports the path under the Discord section.
    expect(logEvents('config_reloaded').at(-1)).toMatchObject({
      applied: `discord.chats[${TEST_DISCORD_CHANNEL_ID}].ignored_user_ids`,
      restart_required: '',
    });

    // Saying it again changes nothing on disk.
    const written = await readFile(fixture.configPath, 'utf8');
    await fixture.commands.run({ name: 'ignoreme' }, CHANNEL, MEMBER);
    expect(await readFile(fixture.configPath, 'utf8')).toBe(written);

    const restored = await fixture.commands.run({ name: 'unignoreme' }, CHANNEL, MEMBER);
    expect(restored).toContain('已恢复接收');
    expect(fixture.configStore.current().config.discord.chats[0]?.ignored_user_ids).toEqual([NEIGHBOUR_ID]);
    expect((await loadConfig(fixture.configPath)).fileConfig.discord?.chats[1]?.ignored_user_ids).toEqual([MEMBER_ID]);
  } finally {
    fixture.store.close();
  }
});

test('/model and /effort write provider, model and thinking level under the Discord channel and apply them at once', async () => {
  const fixture = await setup(bothHosts);
  try {
    const telegramBefore = JSON.stringify(fixture.file().telegram);
    const options = fixture.modelSwitcher.list();
    const index = options.findIndex((option) => option.provider === 'faux' && option.model === SECOND_MODEL) + 1;
    expect(index).toBeGreaterThan(0);

    const switched = await fixture.commands.run({ name: 'model', argument: String(index) }, CHANNEL, DISCORD_ADMIN);
    expect(switched).toContain(`faux / ${SECOND_MODEL}`);
    const afterModel = (await loadConfig(fixture.configPath)).fileConfig;
    expect(afterModel.discord?.chats[0]).toMatchObject({
      id: TEST_DISCORD_CHANNEL_ID,
      provider: 'faux',
      model: SECOND_MODEL,
      thinking_level: 'off',
    });
    // The other channel and the Telegram chat keep following the global model.
    expect(afterModel.discord?.chats[1]).not.toHaveProperty('model');
    expect(JSON.stringify(afterModel.telegram)).toBe(telegramBefore);
    expect(fixture.configStore.current().config.discord.chats[0]?.model).toBe(SECOND_MODEL);

    const effort = await fixture.commands.run({ name: 'effort', argument: 'high' }, CHANNEL, DISCORD_ADMIN);
    expect(effort).toContain('已为本群设置思考强度: high');
    expect((await loadConfig(fixture.configPath)).fileConfig.discord?.chats[0]?.thinking_level).toBe('high');
    expect(fixture.configStore.current().config.discord.chats[0]?.thinking_level).toBe('high');
    expect(logEvents('config_reloaded').at(-1)).toMatchObject({
      applied: `discord.chats[${TEST_DISCORD_CHANNEL_ID}].thinking_level`,
    });

    const clearedEffort = await fixture.commands.run({ name: 'effort', argument: 'default' }, CHANNEL, DISCORD_ADMIN);
    expect(clearedEffort).toContain('已清除本群思考强度覆盖');
    expect((await loadConfig(fixture.configPath)).fileConfig.discord?.chats[0]).not.toHaveProperty('thinking_level');

    const cleared = await fixture.commands.run({ name: 'model', argument: 'default' }, CHANNEL, DISCORD_ADMIN);
    expect(cleared).toContain('已清除本群模型覆盖');
    expect((await loadConfig(fixture.configPath)).fileConfig.discord?.chats[0]).not.toHaveProperty('model');
    expect(fixture.configStore.current().config.discord.chats[0]).not.toHaveProperty('model');
    expect(JSON.stringify(fixture.configStore.current().config.telegram.chats)).toBe(
      JSON.stringify((await loadConfig(fixture.configPath)).config.telegram.chats),
    );
  } finally {
    fixture.store.close();
  }
});

test('a Telegram write does not touch the Discord section, and keeps its numbers', async () => {
  const fixture = await setup(bothHosts);
  try {
    const discordBefore = JSON.stringify(fixture.file().discord);
    const reply = await fixture.commands.run(
      { name: 'effort', argument: 'high' },
      { hostKind: 'telegram', hostChatId: BigInt(CHAT_ID) },
      { id: 42n, name: 'Alice', username: 'alice' },
    );
    expect(reply).toContain('已为本群设置思考强度: high');
    const file = (await loadConfig(fixture.configPath)).fileConfig;
    expect(file.telegram?.chats[0]).toMatchObject({ id: CHAT_ID, thinking_level: 'high' });
    expect(typeof file.telegram?.chats[0]?.id).toBe('number');
    expect(JSON.stringify(file.discord)).toBe(discordBefore);
    expect(logEvents('config_reloaded').at(-1)).toMatchObject({
      applied: `telegram.chats[${CHAT_ID}].thinking_level`,
    });
  } finally {
    fixture.store.close();
  }
});

test('a channel the running configuration does not list is refused and nothing is written', async () => {
  const fixture = await setup(bothHosts);
  try {
    const before = await readFile(fixture.configPath, 'utf8');
    const reply = await fixture.commands.run(
      { name: 'ignoreme' },
      { hostKind: 'discord', hostChatId: 1122334455667788999n },
      MEMBER,
    );
    expect(reply).toBe('本 Chat 未在配置中找到。');
    expect(await readFile(fixture.configPath, 'utf8')).toBe(before);
  } finally {
    fixture.store.close();
  }
});

test('the config writer itself refuses a user id that no Snowflake can be', async () => {
  const fixture = await setup(bothHosts);
  try {
    const before = await readFile(fixture.configPath, 'utf8');
    // 2^64 does not fit a Snowflake; a Telegram-sized bound must not be what rejects it either.
    const result = await fixture.reloader.setChatUserIgnored(
      { hostKind: 'discord', configuredChatId: TEST_DISCORD_CHANNEL_ID },
      18_446_744_073_709_551_616n,
      true,
    );
    expect(result.ok).toBe(false);
    expect(await readFile(fixture.configPath, 'utf8')).toBe(before);

    // A Snowflake far above Telegram's safe-integer bound is a valid member.
    const ok = await fixture.reloader.setChatUserIgnored(
      { hostKind: 'discord', configuredChatId: TEST_DISCORD_CHANNEL_ID },
      BigInt(MEMBER_ID),
      true,
    );
    expect(ok.ok).toBe(true);
  } finally {
    fixture.store.close();
  }
});

test('on Discord a command that carries other pending changes in reports their number, never their paths', async () => {
  const fixture = await setup(bothHosts);
  try {
    // Another channel's entry was edited in the file before the member ran the command.
    await fixture.patch((config) => {
      config.discord!.chats[1]!.ignored_user_ids = [MEMBER_ID, NEIGHBOUR_ID];
    });

    const reply = await fixture.commands.run({ name: 'ignoreme' }, CHANNEL, MEMBER);

    expect(reply).toBe(
      [
        '已忽略你在本 Chat 的消息，配置已立即生效。发送 /unignoreme 可恢复。',
        '同时应用了配置文件中的其它 1 项修改。',
      ].join('\n'),
    );
    expect(reply).not.toContain(SECOND_CHANNEL_ID);
    expect(reply).not.toContain('ignored_user_ids');
  } finally {
    fixture.store.close();
  }
});

test('on Discord a configuration command that fails answers generically and leaves the detail to the operator log', async () => {
  const fixture = await setup(bothHosts);
  try {
    // A valid file whose changed credential the running process cannot resolve.
    await fixture.patch((config) => {
      customProvider(config.providers, 'vision').api_key = { jar: 'missing-entry' };
    });

    const outcome = await fixture.commands.runOutcome({ name: 'ignoreme' }, CHANNEL, MEMBER);

    expect(outcome).toEqual({ kind: 'failed', text: CONFIG_FAILED_REPLY });
    const logged = logEvents('command_config_failed');
    expect(logged).toEqual([expect.objectContaining({ command: 'ignoreme', host: 'discord' })]);
    // The operator's line has the reason; the member's reply has nothing of it.
    expect(JSON.stringify(logged)).toContain('missing-entry');
    expect(outcome.text).not.toContain('missing-entry');
    expect(outcome.text).not.toContain('config.jsonc');
    // The same failure on Telegram stays as detailed as it always was.
    const telegram = await fixture.commands.run(
      { name: 'ignoreme' },
      { hostKind: 'telegram', hostChatId: BigInt(CHAT_ID) },
      { id: 42n, name: 'Alice', username: 'alice' },
    );
    expect(telegram).toContain('已写入 config.jsonc，但应用失败');
    expect(telegram).toContain('missing-entry');
  } finally {
    fixture.store.close();
  }
});
