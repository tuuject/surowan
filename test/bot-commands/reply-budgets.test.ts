import { afterAll, expect, test } from 'vitest';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { BotCommandService } from '../../src/orchestration/bot-commands/index.ts';
import { commandMessages } from '../../src/orchestration/bot-commands/messages/index.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import { ALICE, cleanupDirectories, FIXED_NOW, setup, textUpdate } from './fixtures.ts';

afterAll(cleanupDirectories);

test('German /status formats numbers for its locale and truncates 50 topics within Telegram limit', async () => {
  const { store, commands, ingestion } = await setup((config) => {
    config.telegram.admins = [42];
    const chat = config.telegram.chats[0];
    if (chat === undefined) {
      throw new Error('Expected a chat fixture');
    }
    chat.language = 'de';
  });
  try {
    ingestion.ingest(textUpdate(1, 10, 'hello'), FIXED_NOW);
    const chatId = store.db.prepare<[], { id: bigint }>('SELECT id FROM chats LIMIT 1').get()?.id;
    if (chatId === undefined) {
      throw new Error('Expected a chat row');
    }
    const iso = FIXED_NOW.toISOString();
    for (let index = 0; index < 60; index += 1) {
      const inserted = store.db
        .prepare('INSERT INTO conversations(chat_id, message_thread_id, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(chatId, BigInt(index + 1), iso, iso);
      store.db
        .prepare(
          "INSERT INTO conversation_contexts(conversation_id, head_seq, next_seq, send_count_total, system_prompt_hash, last_active_at, last_gc_at, created_at, updated_at) VALUES (?, 1, 1, 0, 'hash', ?, NULL, ?, ?)",
        )
        .run(Number(inserted.lastInsertRowid), iso, iso, iso);
    }
    store.db
      .prepare(
        "INSERT INTO daily_usage(utc_date, scope, resource, metric, amount, updated_at) VALUES (?, 'chat', '123456789', 'model_tokens', 1234, ?)",
      )
      .run(FIXED_NOW.toISOString().slice(0, 10), iso);

    const raw = await commands.run(
      { name: 'status' },
      { hostKind: 'telegram', hostChatId: 123456789n },
      ALICE,
      FIXED_NOW,
    );
    expect(raw.length).toBeLessThanOrEqual(4_096);
    expect(raw).toContain('1.234 / 300.000');
    expect(raw).not.toContain('1,234');
    const kept = raw.split('\n').filter((line) => line.startsWith('Context')).length;
    expect(kept).toBeLessThan(60);
    const omitted = /Nicht angezeigte Themen-Kontexte: (\d+)\./.exec(raw);
    expect(omitted?.[1]).toBeDefined();
    expect(kept + Number(omitted?.[1])).toBe(60);
  } finally {
    store.close();
  }
});

test('Discord model pages keep all 20 entries per page within 2,000 characters and truncate labels', async () => {
  const { store, loaded, scheduler, configStore } = await setup((config) => {
    config.telegram.admins = [42];
    config.discord = {
      process_bot_messages: false,
      bucket_window_seconds: 15,
      admins: ['987654321098765433'],
      chats: [{ id: TEST_DISCORD_CHANNEL_ID, language: 'en-US' }],
    };
    const provider = config.providers.agent;
    if (provider?.kind !== 'custom') {
      throw new Error('Expected custom agent provider fixture');
    }
    provider.models.push(
      ...Array.from({ length: 40 }, (_, index) => ({
        id: `model-${index + 1}-${'x'.repeat(48)}`,
        name: `Model ${index + 1} ${'y'.repeat(120)}`,
        reasoning: false,
        input: ['text' as const],
        context_window: 128_000,
        max_tokens: 8_192,
        cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 },
      })),
    );
  });
  try {
    const switcher = new AgentModelSwitcher(configStore);
    const reloader = new ConfigReloader({
      loaded,
      store: configStore,
      modelSwitcher: switcher,
      secrets: new SecretStore(),
      validateAgentModel: () => undefined,
      onPublished: () => undefined,
    });
    const commands = new BotCommandService(store, configStore, scheduler, switcher, undefined, reloader);
    const ref = { hostKind: 'discord', hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID) } as const;
    const admin = { ...ALICE, id: 987654321098765433n };
    const pageOne = await commands.run({ name: 'model' }, ref, admin, FIXED_NOW);
    expect(pageOne.length).toBeLessThanOrEqual(2_000);
    expect(pageOne).toContain('Available models (page 1/3, total: 42)');
    expect(pageOne).toContain('Use /model <number> to switch');
    expect(pageOne).not.toContain('omitted');
    const numbers = (text: string) =>
      text
        .split('\n')
        .map((line) => /^(\d+)\. /.exec(line)?.[1])
        .filter((entry): entry is string => entry !== undefined)
        .map(Number);
    expect(numbers(pageOne)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(
      pageOne
        .split('\n')
        .filter((line) => /^\d+\. /.test(line))
        .some((line) => line.endsWith('…')),
    ).toBe(true);

    const pageTwo = await commands.run({ name: 'model', argument: 'page 2' }, ref, admin, FIXED_NOW);
    expect(pageTwo.length).toBeLessThanOrEqual(2_000);
    expect(pageTwo).toContain('Available models (page 2/3, total: 42)');
    expect(numbers(pageTwo)).toEqual(Array.from({ length: 20 }, (_, index) => index + 21));

    const pageThree = await commands.run({ name: 'model', argument: 'page 3' }, ref, admin, FIXED_NOW);
    expect(pageThree.length).toBeLessThanOrEqual(2_000);
    expect(numbers(pageThree)).toEqual([41, 42]);

    const invalid = await commands.run({ name: 'model', argument: '999' }, ref, admin, FIXED_NOW);
    expect(invalid.length).toBeLessThanOrEqual(2_000);
    expect(invalid.startsWith(`${commandMessages('en-US').invalidIndex}Chat model:`)).toBe(true);
    expect(numbers(invalid)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  } finally {
    store.close();
  }
});

test('zh-CN and an unset language keep the legacy bigint percentage formatting above 100%', async () => {
  for (const language of [undefined, 'zh-CN'] as const) {
    const { store, commands } = await setup((config) => {
      config.telegram.admins = [42];
      const chat = config.telegram.chats[0];
      if (chat === undefined) {
        throw new Error('Expected a chat fixture');
      }
      if (language === undefined) {
        delete chat.language;
      } else {
        chat.language = language;
      }
    });
    try {
      store.db
        .prepare(
          "INSERT INTO daily_usage(utc_date, scope, resource, metric, amount, updated_at) VALUES (?, 'chat', '123456789', 'model_tokens', 3000000, ?)",
        )
        .run(FIXED_NOW.toISOString().slice(0, 10), FIXED_NOW.toISOString());
      const status = await commands.run(
        { name: 'status' },
        { hostKind: 'telegram', hostChatId: 123456789n },
        ALICE,
        FIXED_NOW,
      );
      expect(status).toContain('3,000,000 / 300,000 (1000.00%)');
      expect(status).not.toContain('1,000.00%');
    } finally {
      store.close();
    }
  }
});

test('a long model label and a huge apply report stay within the host limit while keeping the switch result', async () => {
  const longId = `agent-model-${'x'.repeat(400)}`;
  let applied = 0;
  const { store, loaded, scheduler, configStore } = await setup((config) => {
    config.telegram.admins = [42];
    const provider = config.providers.agent;
    if (provider?.kind !== 'custom') {
      throw new Error('Expected custom agent provider fixture');
    }
    const model = provider.models[0];
    if (model === undefined) {
      throw new Error('Expected an agent model fixture');
    }
    model.id = longId;
    config.agent!.model = longId;
    const chat = config.telegram.chats[0];
    if (chat === undefined) {
      throw new Error('Expected a chat fixture');
    }
    chat.language = 'en-US';
  });
  try {
    const switcher = new AgentModelSwitcher(configStore);
    const reloader = new ConfigReloader({
      loaded,
      store: configStore,
      modelSwitcher: switcher,
      secrets: new SecretStore(),
      validateAgentModel: () => undefined,
      onPublished: () => undefined,
    });
    const commands = new BotCommandService(store, configStore, scheduler, switcher, undefined, {
      ...reloader,
      configPath: reloader.configPath,
      setChatModel: async () => {
        applied += 1;
        return {
          ok: true,
          fileWritten: true,
          applied: Array.from({ length: 100 }, (_, index) => `other.path.${index}.${'p'.repeat(80)}`),
          restartRequired: [],
        };
      },
    } as unknown as ConfigReloader);
    const ref = { hostKind: 'telegram', hostChatId: 123456789n } as const;
    const status = await commands.run({ name: 'status' }, ref, ALICE, FIXED_NOW);
    expect(status.length).toBeLessThanOrEqual(4_096);
    expect(status).toContain('…');
    const switched = await commands.run({ name: 'model', argument: '1' }, ref, ALICE, FIXED_NOW);
    expect(applied).toBe(1);
    expect(switched.length).toBeLessThanOrEqual(4_096);
    expect(switched.startsWith('Switched this chat to:')).toBe(true);
    expect(switched).toContain('…');
  } finally {
    store.close();
  }
});
