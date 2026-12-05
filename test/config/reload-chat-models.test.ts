import { expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import type { FileConfig } from '../../src/platform/config/index.ts';
import { resolveAgentSettings } from '../../src/platform/config/resolve.ts';
import {
  AGENT_MODEL,
  builtinProvider,
  CHAT_ID,
  customProvider,
  fauxAgent,
  logEvents,
  model,
  SECOND_MODEL,
  setup,
  telegramChat,
} from './reload-fixtures.ts';

test('Chat thinking-level writes preserve model overrides and reset removes only the level', async () => {
  const fixture = await setup();
  try {
    const wrote = await fixture.reloader.setChatThinkingLevel(telegramChat(CHAT_ID), 'high');
    expect(wrote.ok).toBe(true);
    if (!wrote.ok) {
      throw new Error(wrote.message);
    }
    expect(wrote.applied).toContain(`telegram.chats[${CHAT_ID}].thinking_level`);
    const written = await loadConfig(fixture.configPath);
    const fileChat = written.fileConfig.telegram?.chats.find((chat) => chat.id === CHAT_ID);
    expect(fileChat).toMatchObject({ id: CHAT_ID, thinking_level: 'high' });
    expect(fileChat).not.toHaveProperty('provider');
    expect(fixture.configStore.current().config.telegram.chats.find((chat) => chat.id === CHAT_ID)).toMatchObject({
      thinking_level: 'high',
    });

    // The edited file is validated like any other configuration: a level the
    // Chat's effective model does not accept never reaches the disk.
    const before = await fixture.readText();
    const unsupported = await fixture.reloader.setChatThinkingLevel(telegramChat(CHAT_ID), 'xhigh');
    expect(unsupported).toMatchObject({ ok: false, code: 'config_invalid', fileWritten: false });
    expect(await fixture.readText()).toBe(before);

    const reset = await fixture.reloader.resetChatThinkingLevel(telegramChat(CHAT_ID));
    expect(reset.ok).toBe(true);
    const inheritedChat = (await loadConfig(fixture.configPath)).fileConfig.telegram?.chats.find(
      (chat) => chat.id === CHAT_ID,
    );
    expect(inheritedChat).not.toHaveProperty('thinking_level');
    const noOp = await fixture.reloader.resetChatThinkingLevel(telegramChat(CHAT_ID));
    expect(noOp.ok).toBe(true);
    if (!reset.ok || !noOp.ok) {
      throw new Error('Expected successful resets');
    }
    expect(noOp.status.generation).toBe(reset.status.generation);
  } finally {
    fixture.store.close();
  }
});

test('Chat thinking-level writes reject Chats the running process does not know', async () => {
  const fixture = await setup();
  try {
    const before = fixture.configStore.current();
    const original = await fixture.readText();
    const unknown = await fixture.reloader.setChatThinkingLevel(telegramChat(-999), 'high');
    expect(unknown).toMatchObject({ ok: false, code: 'config_invalid', fileWritten: false });
    const missing = await fixture.reloader.resetChatThinkingLevel(telegramChat(-999));
    expect(missing).toMatchObject({ ok: false, code: 'config_invalid', fileWritten: false });
    expect(await fixture.readText()).toBe(original);
    expect(fixture.configStore.current()).toBe(before);
  } finally {
    fixture.store.close();
  }
});

test('Chat switches resolve file IDs after a reorder and preserve other Chats and defaults', async () => {
  const secondChat = -1009876543210;
  const fixture = await setup({
    transform: (config) => {
      config.telegram.chats.push({ id: secondChat });
    },
  });
  try {
    await fixture.patch((config) => {
      config.telegram.chats.reverse();
    });
    const before = fixture.configStore.beginInvocation();
    const result = await fixture.reloader.setChatModel(telegramChat(CHAT_ID), 'faux', SECOND_MODEL);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.message);
    }
    expect(result.applied).toEqual(
      expect.arrayContaining([
        `telegram.chats[${CHAT_ID}].provider`,
        `telegram.chats[${CHAT_ID}].model`,
        `telegram.chats[${CHAT_ID}].thinking_level`,
      ]),
    );
    const written = await loadConfig(fixture.configPath);
    const active = fixture.configStore.current().config;
    expect(written.config.telegram.chats.find((chat) => chat.id === CHAT_ID)).toMatchObject({
      provider: 'faux',
      model: SECOND_MODEL,
      thinking_level: 'off',
    });
    expect(active.telegram.chats.find((chat) => chat.id === CHAT_ID)?.model).toBe(SECOND_MODEL);
    expect(written.config.telegram.chats.find((chat) => chat.id === secondChat)?.model).toBeUndefined();
    expect(active.agent).toEqual(before.config.agent);
    expect(before.config.telegram.chats.find((chat) => chat.id === CHAT_ID)?.model).toBeUndefined();
    expect(logEvents('config_reloaded').at(-1)?.applied).toContain(`telegram.chats[${CHAT_ID}].model`);

    const reset = await fixture.reloader.resetChatModel(telegramChat(CHAT_ID));
    expect(reset.ok).toBe(true);
    const inherited = await loadConfig(fixture.configPath);
    const chat = inherited.config.telegram.chats.find((entry) => entry.id === CHAT_ID);
    expect(chat).not.toHaveProperty('provider');
    expect(chat).not.toHaveProperty('model');
    expect(chat).not.toHaveProperty('thinking_level');
    expect(resolveAgentSettings(inherited.config, chat)).toEqual(resolveAgentSettings(inherited.config));
    const noOp = await fixture.reloader.resetChatModel(telegramChat(CHAT_ID));
    expect(noOp.ok).toBe(true);
    expect(noOp.status.generation).toBe(reset.status.generation);
  } finally {
    fixture.store.close();
  }
});

test('Chat switches reject missing file IDs without writing', async () => {
  const fixture = await setup();
  try {
    const before = fixture.configStore.current();
    const original = await fixture.readText();
    const unknown = await fixture.reloader.setChatModel(telegramChat(-999), 'faux', SECOND_MODEL);
    expect(unknown).toMatchObject({ ok: false, code: 'config_invalid', fileWritten: false });
    expect(await fixture.readText()).toBe(original);
    expect(fixture.configStore.current()).toBe(before);
    await fixture.patch((config) => {
      config.telegram.chats = [{ id: -999 }];
    });
    const removed = await fixture.readText();
    const missing = await fixture.reloader.setChatModel(telegramChat(CHAT_ID), 'faux', SECOND_MODEL);
    expect(missing).toMatchObject({ ok: false, code: 'config_invalid', fileWritten: false });
    expect(await fixture.readText()).toBe(removed);
    expect(fixture.configStore.current()).toBe(before);
  } finally {
    fixture.store.close();
  }
});

test('reload validates every selected Chat model before publishing and rejects deleting its definition', async () => {
  const fixture = await setup();
  try {
    fixture.runtimeWith(fauxAgent());
    const before = fixture.configStore.current();
    await fixture.patch((config) => {
      builtinProvider(config.providers, 'faux').models.push(
        model('tiny-chat', { reasoning: true, context_window: 1_000, max_tokens: 512 }),
      );
      Object.assign(config.telegram.chats[0] ?? {}, { provider: 'faux', model: 'tiny-chat' });
    });
    const rejected = await fixture.reloader.reloadFromFile();
    expect(rejected).toMatchObject({ ok: false, code: 'model_unusable' });
    expect(fixture.configStore.current()).toBe(before);
    expect(logEvents('config_reload_failed').at(-1)?.code).toBe('model_unusable');
    await fixture.patch((config) => {
      const provider = builtinProvider(config.providers, 'faux');
      provider.models = provider.models.filter((entry) => entry.id !== 'tiny-chat');
    });
    const missing = await fixture.reloader.reloadFromFile();
    expect(missing).toMatchObject({ ok: false, code: 'config_invalid' });
    expect(fixture.configStore.current()).toBe(before);
  } finally {
    fixture.store.close();
  }
});

test.each(['model', 'provider'] as const)('a hot-removed Chat no longer protects its %s reference', async (removed) => {
  const fixture = await setup({
    transform: (config) => {
      config.providers.chat = {
        ...customProvider(config.providers, 'agent'),
        models: [model('chat-only'), model('spare')],
      };
      Object.assign(config.telegram.chats[0] ?? {}, { provider: 'chat', model: 'chat-only', thinking_level: 'off' });
      config.telegram.chats.push({ id: -999 });
    },
  });
  try {
    await fixture.patch((config) => {
      config.telegram.chats = config.telegram.chats.filter((chat) => chat.id !== CHAT_ID);
      if (removed === 'provider') {
        delete config.providers.chat;
      } else {
        customProvider(config.providers, 'chat').models = [model('spare')];
      }
    });
    const result = await fixture.reloader.reloadFromFile();
    expect(result.ok).toBe(true);
    expect(fixture.configStore.current().config.telegram.chats.some((chat) => chat.id === CHAT_ID)).toBe(false);
    expect(fixture.configStore.current().models.getModel('chat', 'chat-only')).toBeUndefined();
  } finally {
    fixture.store.close();
  }
});

test.each([
  { levels: ['off', 'low', 'medium', 'high'] as const, weakest: 'off' },
  { levels: ['high', 'low'] as const, weakest: 'low' },
])('global model changes reset incompatible inherited efforts to $weakest', async ({ levels, weakest }) => {
  const compatibleId = -1001111111111;
  const overrideId = -1002222222222;
  const inheritedId = -1003333333333;
  const addedId = -1004444444444;
  const fixture = await setup({
    transform: (config) => {
      const provider = customProvider(config.providers, 'agent');
      provider.models = [
        model('original', { reasoning: true, thinking_levels: ['off', 'low', 'high', 'max'] }),
        model('limited', { reasoning: true, thinking_levels: [...levels] }),
      ];
      Object.assign(config.agent!, { provider: 'agent', model: 'original', thinking_level: 'low' });
      Object.assign(config.telegram.chats[0] ?? {}, { thinking_level: 'max', topic_ids: [42] });
      config.telegram.chats.push(
        { id: compatibleId, thinking_level: 'low' },
        { id: overrideId, provider: 'agent', model: 'original', thinking_level: 'max' },
        { id: inheritedId },
      );
    },
  });
  try {
    // Use the latest file's IDs and overrides, including reordered and new Chats.
    await fixture.patch((config) => {
      config.telegram.chats.reverse();
      config.telegram.chats.push({ id: addedId, thinking_level: 'max' });
    });
    await fixture.writeText(`// Keep this comment\n${await fixture.readText()}`);
    const before = fixture.configStore.beginInvocation();
    const result = await fixture.reloader.setAgentModel('agent', 'limited', await fixture.reloader.revision());
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.message);
    }
    expect(result.chatThinkingResets).toEqual([
      { chatId: String(CHAT_ID), previous: 'max', current: weakest },
      { chatId: String(addedId), previous: 'max', current: weakest },
    ]);
    const written = await loadConfig(fixture.configPath);
    const active = fixture.configStore.current().config;
    for (const config of [written.config, active]) {
      expect(config.agent).toMatchObject({ provider: 'agent', model: 'limited', thinking_level: weakest });
      expect(config.telegram.chats.find((chat) => chat.id === CHAT_ID)).toMatchObject({
        thinking_level: weakest,
        topic_ids: [42],
      });
      expect(config.telegram.chats.find((chat) => chat.id === addedId)?.thinking_level).toBe(weakest);
      expect(config.telegram.chats.find((chat) => chat.id === compatibleId)?.thinking_level).toBe('low');
      expect(
        resolveAgentSettings(
          config,
          config.telegram.chats.find((chat) => chat.id === overrideId),
        ),
      ).toMatchObject({
        provider: 'agent',
        model: 'original',
        thinking_level: 'max',
      });
      expect(config.telegram.chats.find((chat) => chat.id === inheritedId)).not.toHaveProperty('thinking_level');
    }
    expect(before.config.telegram.chats.find((chat) => chat.id === CHAT_ID)?.thinking_level).toBe('max');
    expect(await fixture.readText()).toContain('// Keep this comment');
    const applied = logEvents('config_reloaded').at(-1)?.applied;
    expect(applied).toContain(`telegram.chats[${CHAT_ID}].thinking_level`);
    expect(applied).toContain(`telegram.chats[${addedId}]`);
    const back = await fixture.reloader.setAgentModel('agent', 'original');
    expect(back).toMatchObject({ ok: true, chatThinkingResets: [] });
    expect(
      fixture.configStore.current().config.telegram.chats.find((chat) => chat.id === CHAT_ID)?.thinking_level,
    ).toBe(weakest);
  } finally {
    fixture.store.close();
  }
});

test('concurrent switches in different Chats retain both overrides', async () => {
  const secondChat = -1009876543210;
  const fixture = await setup({
    transform: (config) => {
      config.telegram.chats.push({ id: secondChat });
    },
  });
  try {
    const results = await Promise.all([
      fixture.reloader.setChatModel(telegramChat(CHAT_ID), 'faux', SECOND_MODEL),
      fixture.reloader.setChatModel(telegramChat(secondChat), 'agent', 'agent-model'),
    ]);
    expect(results.every((result) => result.ok)).toBe(true);
    const written = await loadConfig(fixture.configPath);
    expect(written.config.telegram.chats.find((chat) => chat.id === CHAT_ID)?.model).toBe(SECOND_MODEL);
    expect(written.config.telegram.chats.find((chat) => chat.id === secondChat)?.model).toBe('agent-model');
    expect(written.config.agent!.model).toBe(AGENT_MODEL);
  } finally {
    fixture.store.close();
  }
});

test('two concurrent model switches both complete and agree on the last one', async () => {
  const fixture = await setup();
  try {
    const [first, second] = await Promise.all([
      fixture.reloader.setAgentModel('agent', 'agent-model'),
      fixture.reloader.setAgentModel('vision', 'vision-model'),
    ]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(fixture.configStore.current().config.agent).toMatchObject({ provider: 'vision', model: 'vision-model' });
    const written = JSON.parse(await fixture.readText()) as FileConfig;
    expect(written.agent).toMatchObject({ provider: 'vision', model: 'vision-model' });
  } finally {
    fixture.store.close();
  }
});
