/**
 * The single-flight per-Bot menu queue: connection readiness while a scope
 * request is pending, abort/replacement ordering, config-generation replanning,
 * fingerprints, retries and untracked cleanup classification.
 */
import { GrammyError } from 'grammy';
import type { ApiError } from 'grammy/types';
import { afterEach, expect, test } from 'vitest';
import {
  commandMenuFingerprint,
  loadTelegramCommandScopes,
} from '../../src/adapters/local-monolith/telegram/command-scopes.ts';
import { botCommandsFor } from '../../src/ingress/telegram-ingestion/commands.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import { appState, chatMigrations } from '../../src/store/schema/index.ts';
import { closeConnectionFixtures, openConnectionFixture, waitUntil } from './connection-fixtures.ts';

afterEach(async () => {
  await closeConnectionFixtures();
});

const DEFAULT_CHAT = 123456789;
const EN_CHAT = 987654321;
const FR_CHAT = 333333333;

function apiError(errorCode: number, description: string, retryAfter?: number): ApiError {
  return {
    ok: false,
    error_code: errorCode,
    description,
    ...(retryAfter === undefined ? {} : { parameters: { retry_after: retryAfter } }),
  };
}

function telegramError(errorCode: number, description: string, retryAfter?: number): GrammyError {
  return new GrammyError(
    `Call to setMyCommands failed!`,
    apiError(errorCode, description, retryAfter),
    'setMyCommands',
    {},
  );
}

function editConfig(fixture: Awaited<ReturnType<typeof openConnectionFixture>>, edit: (config: RawConfig) => void) {
  const current = fixture.configStore.current();
  const next = structuredClone(current.config);
  edit(next);
  fixture.configStore.publish({ ...current, config: next });
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('connection readiness does not wait for a pending scope request, and shutdown aborts its signal', async () => {
  const entered = deferred();
  const gate = deferred();
  let capturedSignal: AbortSignal | undefined;
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
    configureBot: (bot) => {
      bot.beforeCommand = async (call, signal) => {
        if (call.kind === 'set' && call.scope?.chat_id === EN_CHAT) {
          capturedSignal = signal;
          entered.resolve();
          await gate.promise;
        }
      };
    },
  });
  await fixture.manager.start(fixture.hooks);
  expect(fixture.status().status).toBe('connected');
  await entered.promise;
  expect(capturedSignal?.aborted).toBe(false);
  await fixture.manager.shutdown();
  expect(capturedSignal?.aborted).toBe(true);
  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(fixture.sleeps).toEqual([]);
  expect(loadTelegramCommandScopes(fixture.store, 42).get(EN_CHAT)).toEqual({ status: 'unknown' });
});

test('a same-Bot replacement serializes behind the retired request and applies the latest menu after it settles', async () => {
  const entered = deferred();
  const gate = deferred();
  const fixture = await openConnectionFixture({
    getMe: [
      () => Promise.resolve({ id: 42, first_name: 'Bot', username: 'same_bot' }),
      () => Promise.resolve({ id: 42, first_name: 'Bot', username: 'same_bot' }),
    ],
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
    configureBot: (bot) => {
      if (bot.token === 'telegram-secret') {
        bot.beforeCommand = async (call) => {
          if (call.kind === 'set' && call.scope?.chat_id === EN_CHAT) {
            entered.resolve();
            await gate.promise;
          }
        };
      }
    },
  });
  await fixture.manager.start(fixture.hooks);
  await entered.promise;
  fixture.manager.applyToken({ kind: 'token', token: 'next-token' });
  await waitUntil(() => fixture.bots.length === 2 && fixture.status().status === 'connected');
  expect(fixture.bots[1]?.commandCalls.some((call) => call.scope?.chat_id === EN_CHAT)).toBe(false);

  gate.resolve();
  await waitUntil(() => fixture.bots[1]?.commandCalls.some((call) => call.scope?.chat_id === EN_CHAT) === true);
  await fixture.manager.syncCommands();
  expect(fixture.bots[1]?.commandCalls).toContainEqual({
    kind: 'set',
    commands: botCommandsFor('en-US'),
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
  expect(loadTelegramCommandScopes(fixture.store, 42).get(EN_CHAT)).toEqual({
    status: 'set',
    language: 'en-US',
    fingerprint: commandMenuFingerprint(botCommandsFor('en-US')),
  });
});

test('a generation change replans before the next dispatch and keeps unfinished initial cleanup', async () => {
  const entered = deferred();
  const gate = deferred();
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [
        { id: DEFAULT_CHAT },
        { id: EN_CHAT, language: 'en-US' },
        { id: FR_CHAT, language: 'fr' },
      ];
    },
    configureBot: (bot) => {
      bot.beforeCommand = async (call) => {
        if (
          call.kind === 'set' &&
          call.scope?.chat_id === EN_CHAT &&
          call.commands?.some((entry) => entry.description === botCommandsFor('en-US')[0]?.description)
        ) {
          entered.resolve();
          await gate.promise;
        }
      };
    },
  });
  await fixture.manager.start(fixture.hooks);
  await entered.promise;
  editConfig(fixture, (config) => {
    config.telegram.chats = [
      { id: EN_CHAT, language: 'de', instructions: '' },
      { id: FR_CHAT, language: 'zh-CN', instructions: '' },
    ];
  });
  const sync = fixture.manager.syncCommands();
  gate.resolve();
  await sync;
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  expect(bot.commandCalls).toContainEqual({
    kind: 'set',
    commands: botCommandsFor('de'),
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
  expect(bot.commandCalls.some((call) => call.kind === 'set' && call.scope?.chat_id === FR_CHAT)).toBe(false);
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: DEFAULT_CHAT },
  });
  expect(bot.commandCalls).toContainEqual({
    kind: 'delete',
    commands: null,
    scope: { type: 'chat', chat_id: FR_CHAT },
  });
  expect(loadTelegramCommandScopes(fixture.store, 42).get(EN_CHAT)).toMatchObject({
    status: 'set',
    language: 'de',
  });
});

test('the effective live-ID config wins over a retired configured alias', async () => {
  const oldChat = 444444444;
  const liveChat = 555555555;
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [
        { id: oldChat, language: 'en-US' },
        { id: liveChat, language: 'zh-CN' },
      ];
    },
  });
  fixture.store.orm
    .insert(chatMigrations)
    .values({ oldChatId: BigInt(oldChat), newChatId: BigInt(liveChat), receivedAt: '2026-01-01T00:00:00.000Z' })
    .run();
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  expect(bot.commandCalls.some((call) => call.kind === 'set' && call.scope !== undefined)).toBe(false);
  expect(loadTelegramCommandScopes(fixture.store, 42).size).toBe(0);
});

test('a persisted stale menu fingerprint forces a rewrite even when the language matches', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
  });
  fixture.store.orm
    .insert(appState)
    .values({
      key: 'telegram_command_scopes:42',
      value: JSON.stringify({ [EN_CHAT]: { status: 'set', language: 'en-US', fingerprint: 'stale' } }),
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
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
    scope: { type: 'chat', chat_id: EN_CHAT },
  });
  expect(loadTelegramCommandScopes(fixture.store, 42).get(EN_CHAT)?.status).toBe('set');
  const calls = bot.commandCalls.length;
  await fixture.manager.syncCommands();
  expect(bot.commandCalls).toHaveLength(calls);
});

test('a failed scope write schedules exponential backoff retries and honors retry_after', async () => {
  let attempts = 0;
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
    configureBot: (bot) => {
      bot.beforeCommand = (call) => {
        if (call.kind === 'set' && call.scope?.chat_id === EN_CHAT) {
          attempts += 1;
          if (attempts === 1) {
            throw telegramError(429, 'Too Many Requests', 3);
          }
          if (attempts <= 3) {
            throw new Error('transient menu failure');
          }
        }
      };
    },
  });
  await fixture.manager.start(fixture.hooks);
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  await waitUntil(() => bot.commandCalls.some((call) => call.scope?.chat_id === EN_CHAT));
  expect(fixture.sleeps.slice(0, 3)).toEqual([3_000, 2, 4]);
  expect(loadTelegramCommandScopes(fixture.store, 42).get(EN_CHAT)?.status).toBe('set');
});

test('an untracked cleanup rejected by Telegram is dropped without durable state', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: DEFAULT_CHAT }];
    },
    configureBot: (bot) => {
      bot.beforeCommand = (call) => {
        if (call.kind === 'delete' && call.scope?.chat_id === DEFAULT_CHAT) {
          throw telegramError(400, 'Bad Request: chat not found');
        }
      };
    },
  });
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  expect(loadTelegramCommandScopes(fixture.store, 42).size).toBe(0);
  expect(fixture.sleeps).toEqual([]);
  expect(fixture.events.some((entry) => entry.event === 'telegram_command_scope_failed')).toBe(true);
});

test('a tracked scope Telegram refuses to delete is parked and not retried on later passes', async () => {
  const fixture = await openConnectionFixture({
    transform: (config) => {
      config.telegram.chats = [{ id: EN_CHAT, language: 'en-US' }];
    },
  });
  await fixture.manager.start(fixture.hooks);
  await fixture.manager.syncCommands();
  const bot = fixture.bots[0];
  if (bot === undefined) {
    throw new Error('Expected a connected bot');
  }
  bot.beforeCommand = (call) => {
    if (call.kind === 'delete' && call.scope?.chat_id === EN_CHAT) {
      throw telegramError(400, 'Bad Request: chat migrated');
    }
  };
  editConfig(fixture, (config) => {
    config.telegram.chats = [];
  });
  await fixture.manager.syncCommands();
  expect(loadTelegramCommandScopes(fixture.store, 42).get(EN_CHAT)).toEqual({ status: 'parked' });
  const deletes = bot.commandCalls.filter((call) => call.kind === 'delete' && call.scope?.chat_id === EN_CHAT).length;
  expect(fixture.sleeps).toEqual([]);
  await fixture.manager.syncCommands();
  expect(bot.commandCalls.filter((call) => call.kind === 'delete' && call.scope?.chat_id === EN_CHAT).length).toBe(
    deletes,
  );
});
