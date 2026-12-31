/**
 * Telegram's command menu is global by default; a Chat whose language is not
 * the default gets its own chat-scoped menu, and changing the language or
 * removing the Chat cleans that scope up again without ever blocking the
 * connection.
 */
import { afterEach, expect, test } from 'vitest';
import {
  commandMenuFingerprint,
  loadTelegramCommandScopes,
  syncTelegramCommandScopes,
} from '../../src/adapters/local-monolith/telegram/command-scopes.ts';
import type { RunningTelegram } from '../../src/adapters/local-monolith/telegram/connection-support.ts';
import { botCommandsFor } from '../../src/ingress/telegram-ingestion/commands.ts';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import { chatMigrations } from '../../src/store/schema/index.ts';
import {
  type ConnectionFixture,
  closeConnectionFixtures,
  type FakeCommandCall,
  openConnectionFixture,
  waitUntil,
} from './connection-fixtures.ts';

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
  await fixture.manager.syncCommands();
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

test('a Chat that opens /pause to members gets a menu without the admin marker, and gives it back', async () => {
  const GROUP = -1001234567890;
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: GROUP, pause_by_members: true }];
    },
  });
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  const scope = { type: 'chat', chat_id: GROUP } as const;
  const pauseIn = (call: FakeCommandCall | undefined) =>
    call?.commands?.find((entry) => entry.command === 'pause')?.description;
  expect(pauseIn(bot.commandCalls.find((call) => call.kind === 'set' && call.scope === undefined))).toBe(
    '暂停本群互动（仅管理员）',
  );
  const own = bot.commandCalls.filter((call) => call.kind === 'set' && call.scope !== undefined);
  expect(own).toEqual([{ kind: 'set', commands: botCommandsFor('zh-CN', { pause_by_members: true }), scope }]);
  expect(pauseIn(own[0])).toBe('暂停本群互动');

  // The same language with another menu is a change of its own.
  bot.commandCalls.length = 0;
  editConfig(fixture, (config) => {
    findChat(config, GROUP)!.language = 'en-US';
  });
  await fixture.manager.syncCommands();
  editConfig(fixture, (config) => {
    delete findChat(config, GROUP)!.pause_by_members;
  });
  await fixture.manager.syncCommands();
  expect(bot.commandCalls.map(pauseIn)).toEqual([
    'Pause interaction in this chat',
    'Pause interaction in this chat (admin only)',
  ]);

  bot.commandCalls.length = 0;
  editConfig(fixture, (config) => {
    delete findChat(config, GROUP)!.language;
  });
  await fixture.manager.syncCommands();
  expect(bot.commandCalls).toEqual([{ kind: 'delete', commands: null, scope }]);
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
  await fixture.manager.syncCommands();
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
  await fixture.manager.syncCommands();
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
  await fixture.manager.syncCommands();
  expect(fixture.status().status).toBe('connected');
  expect(fixture.events.some((entry) => entry.event === 'command_registration_failed')).toBe(true);
  const bot = fixture.bots[0];
  expect(bot?.commandCalls).toContainEqual({
    kind: 'set',
    commands: botCommandsFor('en-US'),
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
});

test('configured IDs follow migration chains and the live supergroup gets the scoped menu', async () => {
  const liveId = 444444444;
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
  });
  fixture.store.orm
    .insert(chatMigrations)
    .values({ oldChatId: BigInt(EN_CHAT), newChatId: BigInt(liveId), receivedAt: '2026-01-01T00:00:00.000Z' })
    .run();
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  expect(bot.commandCalls).toContainEqual({
    kind: 'set',
    commands: botCommandsFor('en-US'),
    scope: { type: 'chat', chat_id: liveId },
  });
  expect(bot.commandCalls.some((call) => call.kind === 'set' && call.scope?.chat_id === EN_CHAT)).toBe(false);
});

test('managed scope ids persist and a removed chat is deleted even without the original live instance', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
  });
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  expect(loadTelegramCommandScopes(fixture.store, 42).get(EN_CHAT)).toEqual({
    status: 'set',
    language: 'en-US',
    fingerprint: commandMenuFingerprint(botCommandsFor('en-US')),
  });

  editConfig(fixture, (config) => {
    config.telegram.chats = [];
  });
  const calls: FakeCommandCall[] = [];
  const instance = {
    api: {
      setMyCommands: async (
        commands: readonly { readonly command: string; readonly description: string }[],
        other?: { readonly scope?: { readonly type: 'chat'; readonly chat_id: number } },
      ) => {
        calls.push({ kind: 'set', commands, scope: other?.scope });
        return true;
      },
      deleteMyCommands: async (other?: { readonly scope?: { readonly type: 'chat'; readonly chat_id: number } }) => {
        calls.push({ kind: 'delete', commands: null, scope: other?.scope });
        return true;
      },
    },
    me: { id: 42 },
    commandAbort: new AbortController(),
  } as unknown as RunningTelegram;
  await syncTelegramCommandScopes({
    store: fixture.store,
    configStore: fixture.configStore,
    instance,
    initial: false,
    migration: false,
    cleanupCandidates: new Set(),
    isCurrent: () => true,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    redact: () => 'redacted',
  });
  expect(calls).toContainEqual({ kind: 'delete', commands: null, scope: { type: 'chat', chat_id: EN_CHAT } });
  expect(loadTelegramCommandScopes(fixture.store, 42).size).toBe(0);
});

test('failed deletions stay pending and retry on later syncs, including default-language cleanup', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: DEFAULT_CHAT }, { id: EN_CHAT, language: 'en-US' }];
    },
    configureBot: (bot) => {
      bot.failCommand = (call) => call.kind === 'delete' && call.scope?.chat_id === DEFAULT_CHAT;
    },
  });
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  expect(loadTelegramCommandScopes(fixture.store, 42).get(DEFAULT_CHAT)).toEqual({ status: 'delete-pending' });
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  bot.failCommand = undefined;
  bot.commandCalls.length = 0;
  await fixture.manager.syncCommands();
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: DEFAULT_CHAT },
  });
  expect(loadTelegramCommandScopes(fixture.store, 42).has(DEFAULT_CHAT)).toBe(false);

  bot.failCommand = (call) => call.kind === 'delete' && call.scope?.chat_id === EN_CHAT;
  editConfig(fixture, (config) => {
    config.telegram.chats = [{ id: DEFAULT_CHAT, instructions: '' }];
  });
  await fixture.manager.syncCommands();
  expect(loadTelegramCommandScopes(fixture.store, 42).get(EN_CHAT)).toEqual({ status: 'delete-pending' });
  bot.failCommand = undefined;
  bot.commandCalls.length = 0;
  await fixture.manager.syncCommands();
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
  expect(loadTelegramCommandScopes(fixture.store, 42).size).toBe(0);
});

test('recording a migration through ingestion triggers a live menu sync', async () => {
  const liveId = 555555555;
  let fixture: ConnectionFixture;
  let ingestion: TelegramIngestion | undefined;
  fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
    createIngestion: (me) => {
      ingestion = new TelegramIngestion(fixture.store, fixture.configStore, me);
      return ingestion;
    },
  });
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  const bot = fixture.bots[0];
  if (bot === undefined || ingestion === undefined) {
    throw new Error('Expected a connected bot and ingestion');
  }
  bot.commandCalls.length = 0;
  ingestion.ingest(
    {
      update_id: 1,
      message: {
        message_id: 1,
        date: 1_700_000_000,
        chat: { id: EN_CHAT, type: 'group', title: 'Old group' },
        migrate_to_chat_id: liveId,
      },
    } as unknown as Parameters<typeof ingestion.ingest>[0],
    new Date('2026-01-01T00:00:00.000Z'),
  );
  await waitUntil(() => bot.commandCalls.some((call) => call.scope?.chat_id === liveId && call.kind === 'set'));
  expect(bot.commandCalls).toContainEqual({
    kind: 'set',
    commands: botCommandsFor('en-US'),
    scope: { type: 'chat', chat_id: liveId },
  });
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
});

test('a newly recorded migration cleans up the newly discovered live ID', async () => {
  const liveId = 666666666;
  let fixture: ConnectionFixture;
  let ingestion: TelegramIngestion | undefined;
  fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: DEFAULT_CHAT }];
    },
    createIngestion: (me) => {
      ingestion = new TelegramIngestion(fixture.store, fixture.configStore, me);
      return ingestion;
    },
  });
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  const bot = fixture.bots[0];
  if (bot === undefined || ingestion === undefined) {
    throw new Error('Expected a connected bot and ingestion');
  }
  bot.commandCalls.length = 0;
  ingestion.ingest(
    {
      update_id: 1,
      message: {
        message_id: 1,
        date: 1_700_000_000,
        chat: { id: DEFAULT_CHAT, type: 'group', title: 'Old group' },
        migrate_to_chat_id: liveId,
      },
    } as unknown as Parameters<typeof ingestion.ingest>[0],
    new Date('2026-01-01T00:00:00.000Z'),
  );
  await waitUntil(() => bot.commandCalls.some((call) => call.kind === 'delete' && call.scope?.chat_id === liveId));
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: liveId },
  });
});
