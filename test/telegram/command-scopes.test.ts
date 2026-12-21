/**
 * Telegram's command menu is global by default; a Chat whose language is not
 * the default gets its own chat-scoped menu, and changing the language or
 * removing the Chat cleans that scope up again without ever blocking the
 * connection.
 */
import { afterEach, expect, test } from 'vitest';
import { botCommandsFor } from '../../src/ingress/telegram-ingestion/commands.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import { closeConnectionFixtures, openConnectionFixture } from './connection-fixtures.ts';

afterEach(async () => {
  await closeConnectionFixtures();
});

const DEFAULT_CHAT = 123456789;
const EN_CHAT = 987654321;
const JA_CHAT = 222222222;
const FR_CHAT = 333333333;

function editConfig(fixture: Awaited<ReturnType<typeof openConnectionFixture>>, edit: (config: RawConfig) => void) {
  const current = fixture.configStore.current();
  const next = structuredClone(current.config);
  edit(next);
  fixture.configStore.publish({ ...current, config: next });
}

function findChat(config: RawConfig, id: number) {
  return config.telegram.chats.find((chat) => chat.id === id);
}

test('connecting registers the default menu and scopes every non-default Chat', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [
        { id: DEFAULT_CHAT },
        { id: EN_CHAT, language: 'en-US' },
        { id: JA_CHAT, language: 'ja' },
      ];
    },
  });
  await fixture.manager.start(fixture.hooks);
  expect(fixture.status().status).toBe('connected');
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  const global = bot.commandCalls.filter((call) => call.kind === 'set' && call.scope === undefined);
  expect(global).toHaveLength(1);
  expect(global[0]?.commands).toEqual(botCommandsFor('zh-CN'));
  const scopedSet = bot.commandCalls.filter((call) => call.kind === 'set' && call.scope !== undefined);
  expect(scopedSet).toEqual(
    expect.arrayContaining([
      { kind: 'set', commands: botCommandsFor('en-US'), scope: { type: 'chat', chat_id: EN_CHAT } },
      { kind: 'set', commands: botCommandsFor('ja'), scope: { type: 'chat', chat_id: JA_CHAT } },
    ]),
  );
  expect(scopedSet).toHaveLength(2);
  // A configured Chat on the default language has no scope of its own; cleanup clears any stale one.
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: DEFAULT_CHAT },
  });
});

test('hot configuration updates resynchronize changed, defaulted and removed Chat scopes', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [
        { id: DEFAULT_CHAT },
        { id: EN_CHAT, language: 'en-US' },
        { id: JA_CHAT, language: 'ja' },
      ];
    },
  });
  await fixture.manager.start(fixture.hooks);
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  bot.commandCalls.length = 0;

  editConfig(fixture, (config) => {
    const chat = findChat(config, EN_CHAT);
    if (chat !== undefined) {
      chat.language = 'de';
    }
  });
  await fixture.manager.syncCommands();
  expect(bot.commandCalls.at(-1)).toEqual({
    kind: 'set',
    commands: botCommandsFor('de'),
    scope: { type: 'chat', chat_id: EN_CHAT },
  });

  bot.commandCalls.length = 0;
  editConfig(fixture, (config) => {
    const chat = findChat(config, EN_CHAT);
    if (chat !== undefined) {
      chat.language = 'zh-CN';
    }
    config.telegram.chats = config.telegram.chats.filter((chat) => chat.id !== JA_CHAT);
    config.telegram.chats.push({ id: FR_CHAT, language: 'fr', instructions: '' });
  });
  await fixture.manager.syncCommands();
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: JA_CHAT },
  });
  expect(bot.commandCalls).toContainEqual({
    kind: 'set',
    commands: botCommandsFor('fr'),
    scope: { type: 'chat', chat_id: FR_CHAT },
  });
  expect(bot.commandCalls.some((call) => call.scope?.chat_id === DEFAULT_CHAT)).toBe(false);
});

test('a scope update that Telegram refuses is logged and never blocks the connection', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: DEFAULT_CHAT }, { id: EN_CHAT, language: 'en-US' }];
    },
    configureBot: (bot) => {
      bot.failCommand = (call) => call.scope?.chat_id === EN_CHAT;
    },
  });
  await fixture.manager.start(fixture.hooks);
  expect(fixture.status().status).toBe('connected');
  expect(fixture.events.some((entry) => entry.event === 'telegram_command_scope_failed')).toBe(true);
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  expect(bot.commandCalls.some((call) => call.scope?.chat_id === EN_CHAT)).toBe(false);

  // The next sync retries the failed scope and succeeds once Telegram accepts it.
  bot.failCommand = undefined;
  await fixture.manager.syncCommands();
  expect(bot.commandCalls).toContainEqual({
    kind: 'set',
    commands: botCommandsFor('en-US'),
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
});

test('a global menu registration failure does not prevent scoped menus from syncing', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
    configureBot: (bot) => {
      bot.failCommand = (call) => call.scope === undefined;
    },
  });
  await fixture.manager.start(fixture.hooks);
  expect(fixture.status().status).toBe('connected');
  expect(fixture.events.some((entry) => entry.event === 'command_registration_failed')).toBe(true);
  const bot = fixture.bots[0];
  expect(bot?.commandCalls).toContainEqual({
    kind: 'set',
    commands: botCommandsFor('en-US'),
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
});
