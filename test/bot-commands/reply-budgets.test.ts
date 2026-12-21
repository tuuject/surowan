import { afterAll, expect, test } from 'vitest';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { BotCommandService } from '../../src/orchestration/bot-commands/index.ts';
import { commandMessages } from '../../src/orchestration/bot-commands/messages/index.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import { ALICE, FIXED_NOW, cleanupDirectories, setup, textUpdate } from './fixtures.ts';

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
    for (let index = 0; index < 50; index += 1) {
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
    expect(raw).toContain('weitere Themen-Kontexte wurden ausgelassen');
    expect(raw.split('\n').filter((line) => line.startsWith('Context')).length).toBeLessThan(50);
  } finally {
    store.close();
  }
});

test('Discord model pages stay within 2,000 characters and keep numbering, hints and omitted count', async () => {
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
    const menu = await commands.run({ name: 'model' }, ref, admin, FIXED_NOW);
    expect(menu.length).toBeLessThanOrEqual(2_000);
    expect(menu).toContain('Available models (page 1/');
    expect(menu).toContain('1. ');
    expect(menu).toContain('Use /model <number> to switch');
    expect(menu).toMatch(/and \d+ more models omitted\./);
    const invalid = await commands.run({ name: 'model', argument: '999' }, ref, admin, FIXED_NOW);
    expect(invalid.length).toBeLessThanOrEqual(2_000);
    expect(invalid.startsWith(`${commandMessages('en-US').invalidIndex}Chat model:`)).toBe(true);
  } finally {
    store.close();
  }
});
