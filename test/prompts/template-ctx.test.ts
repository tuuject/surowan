import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { ContextBuilder } from '../../src/context/builder/index.ts';
import { ContextRefStore } from '../../src/context/refs.ts';
import { renderDoctorAgentPrompt } from '../../src/doctor/index.ts';
import { composeMouthpiecePrompt } from '../../src/platform/mouthpiece.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import { ImConnectionRegistry } from '../../src/platform/im-connection.ts';
import { configuredPromptTemplateUnknownVariables } from '../../src/platform/config/prompt-template-warnings.ts';
import { standingWarnings } from '../../src/platform/warning-catalog.ts';
import { chats } from '../../src/store/schema/index.ts';
import { seedPlaygroundRoom } from '../fixtures/playground-room.ts';
import { closeConnectionFixtures, openChain } from '../discord/chain-fixtures.ts';
import { chainWithInvocation } from '../discord/send-fixtures.ts';
import { fixture as replayFixture, stablePrompt } from '../replay/fixtures.ts';
import { testConfigJsonc, writeTestConfig } from '../helpers.ts';

afterEach(closeConnectionFixtures);

const directories: string[] = [];
const stores: SqliteStore[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

async function localConfig(): Promise<{
  readonly store: SqliteStore;
  readonly loaded: Awaited<ReturnType<typeof loadConfig>>;
}> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-template-ctx-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath);
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  stores.push(store);
  return { store, loaded };
}

function stableFor(store: SqliteStore, config: RawConfig, invocationId: bigint) {
  const builder = new ContextBuilder(store, new ContextRefStore(store, { ttlHours: () => 72 }));
  const identity = builder.identity(config, invocationId);
  return builder.buildSystemPrompt(config, identity, false, {
    provider: config.agent.provider ?? 'unconfigured',
    model: config.agent.model ?? 'unconfigured',
  });
}

test('builder ctx for a Telegram group, Telegram private chat, Discord channel and Playground room', async () => {
  const telegram = await replayFixture();
  const group = stablePrompt(telegram.store, telegram.loaded.config, telegram.seed.invocationA);
  expect(group.templateValues.ctx).toEqual({
    platform: 'telegram',
    is_telegram: true,
    is_discord: false,
    is_playground: false,
    is_private: false,
    is_group: true,
    group_name: 'Surowan Test Group',
  });

  telegram.store.orm
    .update(chats)
    .set({ type: 'private', title: 'Alice' })
    .where(eq(chats.id, telegram.seed.chatId))
    .run();
  const direct = stablePrompt(telegram.store, telegram.loaded.config, telegram.seed.invocationA);
  expect(direct.templateValues.ctx).toEqual({
    platform: 'telegram',
    is_telegram: true,
    is_discord: false,
    is_playground: false,
    is_private: true,
    is_group: false,
    group_name: '',
  });

  const discord = await openChain();
  const discordInvocation = await chainWithInvocation(discord);
  discord.store.orm.update(chats).set({ title: null }).run();
  const unknownTitle = stableFor(discord.store, discord.configStore.current().config, discordInvocation);
  expect(unknownTitle.templateValues.ctx.group_name).toBe('');
  discord.store.orm.update(chats).set({ title: '  gen\nline\t\u0007 ' }).run();
  const discordStable = stableFor(discord.store, discord.configStore.current().config, discordInvocation);
  expect(discordStable.templateValues.ctx).toEqual({
    platform: 'discord',
    is_telegram: false,
    is_discord: true,
    is_playground: false,
    is_private: false,
    is_group: true,
    group_name: 'gen line',
  });
  await discord.closeChain();

  const { store, loaded } = await localConfig();
  const room = seedPlaygroundRoom(store);
  const roomStable = stableFor(store, loaded.config, room.invocationId);
  expect(roomStable.templateValues.ctx).toEqual({
    platform: 'playground',
    is_telegram: false,
    is_discord: false,
    is_playground: true,
    is_private: false,
    is_group: true,
    group_name: 'Playground Room',
  });
});

test('ctx.group_name collapses control characters, trims and caps at 128 characters', async () => {
  const telegram = await replayFixture();
  const noisy = `  Line1\nLine2\t\u0007${'x'.repeat(200)}  `;
  telegram.store.orm.update(chats).set({ title: noisy }).where(eq(chats.id, telegram.seed.chatId)).run();
  const stable = stablePrompt(telegram.store, telegram.loaded.config, telegram.seed.invocationA);
  expect(stable.templateValues.ctx.group_name).toBe(`Line1 Line2 ${'x'.repeat(200)}`.trim().slice(0, 128));
  expect(stable.templateValues.ctx.group_name).toHaveLength(128);

  const emojiCutoff = `${'a'.repeat(127)}😀${'b'.repeat(20)}`;
  telegram.store.orm.update(chats).set({ title: emojiCutoff }).where(eq(chats.id, telegram.seed.chatId)).run();
  const withEmoji = stablePrompt(telegram.store, telegram.loaded.config, telegram.seed.invocationA);
  expect(withEmoji.templateValues.ctx.group_name).toBe(`${'a'.repeat(127)}😀`);
  expect([...withEmoji.templateValues.ctx.group_name]).toHaveLength(128);
});

test('reported names are redacted before bounding on every call, with current secret knowledge', async () => {
  const { loaded } = await localConfig();
  const secret = 'topsecretvalue';
  const config: RawConfig = {
    ...loaded.config,
    agent: {
      ...loaded.config.agent,
      system_prompt: `{{ ${'a'.repeat(58)}${secret}tail }} vs {{ ${secret} }}`,
    },
  };
  let secretKnown = false;
  const redactor = {
    redact: (text: string): string => (secretKnown ? text.replaceAll(secret, '[REDACTED]') : text),
  };
  const before = configuredPromptTemplateUnknownVariables(config, redactor);
  const [longBefore, shortBefore] = before[0]?.names ?? [];
  expect(shortBefore).toBe(secret);
  expect(longBefore?.endsWith('…')).toBe(true);
  expect([...(longBefore ?? '')]).toHaveLength(64);
  expect(longBefore?.startsWith('a'.repeat(58))).toBe(true);

  // The same RawConfig snapshot and redactor object now know the secret: the
  // next call must redact before truncating, with no stale redacted cache.
  secretKnown = true;
  const after = configuredPromptTemplateUnknownVariables(config, redactor);
  const [longAfter, shortAfter] = after[0]?.names ?? [];
  expect(shortAfter).toBe('[REDACTED]');
  expect(longAfter?.startsWith(`${'a'.repeat(58)}[`)).toBe(true);
  expect(longAfter).not.toContain(secret.slice(0, 6));
  expect(longAfter?.endsWith('…')).toBe(true);
  expect([...(longAfter ?? '')]).toHaveLength(64);
});

test('unknown template entries are cached per config snapshot object', async () => {
  const { loaded } = await localConfig();
  const config: RawConfig = {
    ...loaded.config,
    agent: { ...loaded.config.agent, system_prompt: 'Global {{ agent.api_key }}' },
  };
  const first = configuredPromptTemplateUnknownVariables(config);
  expect(configuredPromptTemplateUnknownVariables(config)).toEqual(first);
  expect(first).toEqual([{ layer: 'global', chat_id: null, names: ['agent.api_key'] }]);
});

test('mouthpiece and doctor render with the empty no-Chat ctx', async () => {
  const { loaded } = await localConfig();
  const template = '{{ ctx.platform }}|{{#ctx.is_group}}G{{/ctx.is_group}}{{^ctx.is_group}}N{{/ctx.is_group}}';
  const config: RawConfig = { ...loaded.config, agent: { ...loaded.config.agent, system_prompt: template } };
  expect(renderDoctorAgentPrompt(config)).toBe('|N');
  expect(composeMouthpiecePrompt(config, { provider: 'agent', model: 'agent-model' }).endsWith('\n\n|N')).toBe(true);
});

test('standing warning names unknown variables per layer and chat, ignoring HTML comments', async () => {
  const { loaded } = await localConfig();
  const base = loaded.config;
  const config: RawConfig = {
    ...base,
    agent: {
      ...base.agent,
      system_prompt: 'Global {{ agent.api_key }}<!-- {{ ignored_global }} -->',
    },
    telegram: {
      ...base.telegram,
      chats: base.telegram.chats.map((chat) => ({
        ...chat,
        instructions: 'Telegram {{ nope }} <!-- {{ ignored_chat }} -->',
      })),
    },
    discord: {
      ...base.discord,
      chats: [
        ...base.discord.chats,
        {
          id: '1122334455667788990',
          instructions: 'Discord {{#ctx}}{{ relative_unknown }}{{/ctx}}',
        },
      ],
    },
  };
  const warnings = standingWarnings(config, new ImConnectionRegistry());
  expect(warnings).toContainEqual(
    expect.objectContaining({
      kind: 'standing',
      code: 'prompt_template_unknown_variable',
      category: 'config',
      severity: 'warning',
      variables: {
        entries: [
          { layer: 'global', chat_id: null, names: ['agent.api_key'] },
          { layer: 'group', host: 'telegram', chat_id: '123456789', names: ['nope'] },
          { layer: 'group', host: 'discord', chat_id: '1122334455667788990', names: ['relative_unknown'] },
        ],
      },
    }),
  );
  const clean = standingWarnings(
    {
      ...base,
      agent: { ...base.agent, system_prompt: 'Clean {{ agent.model }}' },
      telegram: { ...base.telegram, chats: base.telegram.chats.map((chat) => ({ ...chat, instructions: '' })) },
      discord: { ...base.discord, chats: [] },
    },
    new ImConnectionRegistry(),
  );
  expect(clean.map((warning) => warning.code)).not.toContain('prompt_template_unknown_variable');
});

test('config loader appends one warning per layer or Chat with unknown template variables', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-template-loader-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory),
    'Global {{ agent.api_key }}<!-- {{ ignored_comment }} -->',
    'Telegram {{#ctx}}{{ missing }}{{/ctx}}',
  );
  const loaded = await loadConfig(configPath);
  expect(loaded.warnings).toEqual([
    'agent.system_prompt_file contains unknown template variables: agent.api_key',
    'telegram chat 123456789 instructions_file contains unknown template variables: missing',
  ]);
});
