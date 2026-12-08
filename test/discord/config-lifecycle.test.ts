/**
 * The lifecycle of every `discord` field: which edits a running process adopts
 * (hot) and which wait for a restart, derived from a real `diffConfig` run over
 * two really loaded configurations.
 *
 * The same field has the same lifecycle on Telegram, so a user who learned one
 * section knows the other. Each row also pins the candidate: a hot edit is in
 * it, a restart-only edit is not, and nothing leaks into the Telegram section.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { type ConfigChange, diffConfig } from '../../src/platform/config/diff.ts';
import { classify } from '../../src/platform/config/diff-merge.ts';
import { type DiscordOnlyFixtureConfig, TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import { testDiscordConfigJsonc } from '../fixtures/discord-config.ts';
import { testConfigJsonc, writeTestConfig } from '../helpers.ts';
import { SECOND_CHANNEL_ID } from '../config/discord-fixtures.ts';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

type Edit = (config: DiscordOnlyFixtureConfig) => void;

/** The diff between a Discord deployment and the same one with `next` applied. */
async function diffOf(next: Edit, base?: Edit, files: Readonly<Record<string, string>> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-dc-lifecycle-'));
  directories.push(directory);
  const activePath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, activePath, testDiscordConfigJsonc(directory, base));
  const active = await loadConfig(activePath);
  const filePath = join(directory, 'next.jsonc');
  await writeTestConfig(
    directory,
    filePath,
    testDiscordConfigJsonc(directory, (config) => {
      base?.(config);
      next(config);
    }),
  );
  // After the base prompt files were read, so the file side sees these instead.
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), content);
  }
  const file = await loadConfig(filePath);
  return diffConfig({ file: active.fileConfig, raw: active.config }, { file: file.fileConfig, raw: file.config });
}

const kindOf = (changes: readonly ConfigChange[], path: string) => changes.find((change) => change.path === path)?.kind;
const CHAT = `discord.chats[${TEST_DISCORD_CHANNEL_ID}]`;

describe('hot fields are adopted by the candidate', () => {
  test('a new Chat and a removed Chat', async () => {
    const added = await diffOf((config) => {
      config.discord.chats.push({ id: SECOND_CHANNEL_ID });
    });
    expect(added.changes).toEqual([{ path: `discord.chats[${SECOND_CHANNEL_ID}]`, kind: 'hot' }]);
    expect(added.candidate.raw.discord.chats.map((chat) => chat.id)).toEqual([
      TEST_DISCORD_CHANNEL_ID,
      SECOND_CHANNEL_ID,
    ]);
    expect(added.candidate.file.discord?.chats.map((chat) => chat.id)).toEqual([
      TEST_DISCORD_CHANNEL_ID,
      SECOND_CHANNEL_ID,
    ]);

    const removed = await diffOf((config) => {
      config.discord.chats = [];
    });
    expect(removed.changes).toEqual([{ path: CHAT, kind: 'hot' }]);
    expect(removed.candidate.raw.discord.chats).toEqual([]);
  });

  test('the token as one value, whatever the SecretRef is made of', async () => {
    const rotated = await diffOf((config) => {
      config.discord.token = { jar: 'discord-2' };
    });
    expect(rotated.changes).toEqual([{ path: 'discord.token', kind: 'hot' }]);
    expect(rotated.candidate.raw.discord.token).toEqual({ jar: 'discord-2' });

    // `jar` → `env` replaces the whole reference: no half-merged `{ jar, env }`.
    const other = await diffOf((config) => {
      config.discord.token = { env: 'DISCORD_TOKEN' };
    });
    expect(other.changes).toEqual([{ path: 'discord.token', kind: 'hot' }]);
    expect(other.candidate.raw.discord.token).toEqual({ env: 'DISCORD_TOKEN' });

    const cleared = await diffOf((config) => {
      delete config.discord.token;
    });
    expect(cleared.changes).toEqual([{ path: 'discord.token', kind: 'hot' }]);
    expect(cleared.candidate.raw.discord.token).toBeUndefined();
  });

  test('the Bucket timing and the administrators', async () => {
    const diff = await diffOf((config) => {
      config.discord.bucket_window_seconds = 20;
      config.discord.bucket_max_seconds = 90;
      config.discord.bucket_bump_seconds = 7;
      config.discord.admins = ['987654321098765433'];
    });
    expect(diff.changes).toEqual([
      { path: 'discord.admins', kind: 'hot' },
      { path: 'discord.bucket_bump_seconds', kind: 'hot' },
      { path: 'discord.bucket_max_seconds', kind: 'hot' },
      { path: 'discord.bucket_window_seconds', kind: 'hot' },
    ]);
    expect(diff.candidate.raw.discord).toMatchObject({
      bucket_window_seconds: 20,
      bucket_max_seconds: 90,
      bucket_bump_seconds: 7,
      admins: ['987654321098765433'],
    });
  });

  test('whether other bots are processed, without touching the Telegram switch', async () => {
    const diff = await diffOf((config) => {
      config.discord.process_bot_messages = true;
    });
    expect(diff.changes).toEqual([{ path: 'discord.process_bot_messages', kind: 'hot' }]);
    expect(diff.candidate.raw.discord.process_bot_messages).toBe(true);
    expect(diff.candidate.raw.telegram.process_bot_messages).toBe(false);
  });

  test("a Chat's model, thinking level, ignored users and dictionary mode", async () => {
    const diff = await diffOf((config) => {
      const chat = config.discord.chats[0]!;
      chat.provider = 'agent';
      chat.model = 'agent-model';
      chat.thinking_level = 'high';
      chat.ignored_user_ids = ['1234567890123456789'];
      chat.dictionary_injection_mode = 'on_demand';
    });
    expect(diff.changes.map((change) => [change.path, change.kind])).toEqual([
      [`${CHAT}.dictionary_injection_mode`, 'hot'],
      [`${CHAT}.ignored_user_ids`, 'hot'],
      [`${CHAT}.model`, 'hot'],
      [`${CHAT}.provider`, 'hot'],
      [`${CHAT}.thinking_level`, 'hot'],
    ]);
    expect(diff.candidate.raw.discord.chats[0]).toMatchObject({
      provider: 'agent',
      model: 'agent-model',
      thinking_level: 'high',
      ignored_user_ids: ['1234567890123456789'],
      dictionary_injection_mode: 'on_demand',
    });
  });

  test("a Chat's instructions file, by path and by content", async () => {
    const changed = await diffOf(
      (config) => {
        config.discord.chats[0]!.instructions_file = 'other-instructions.md';
      },
      undefined,
      { 'other-instructions.md': 'a different prompt' },
    );
    expect(changed.changes).toEqual([{ path: `${CHAT}.instructions_file`, kind: 'hot' }]);
    expect(changed.candidate.raw.discord.chats[0]?.instructions).toBe('a different prompt');
  });

  test("editing only a Chat's prompt file, with the path unchanged, still reaches the candidate", async () => {
    // The JSONC does not change at all: only the text of `chat-instructions.md`
    // does. A merge that compared paths alone would record nothing and publish
    // the new file hash with the old prompt.
    const diff = await diffOf(() => undefined, undefined, { 'chat-instructions.md': 'a rewritten prompt' });

    expect(diff.changes).toEqual([{ path: `${CHAT}.instructions_file`, kind: 'hot' }]);
    expect(diff.candidate.raw.discord.chats[0]?.instructions).toBe('a rewritten prompt');
    expect(diff.candidate.file.discord?.chats[0]?.instructions_file).toBe('chat-instructions.md');
  });

  test('the same prompt text under another path is a change too, and an identical file is none', async () => {
    const renamed = await diffOf(
      (config) => {
        config.discord.chats[0]!.instructions_file = 'copy.md';
      },
      undefined,
      { 'copy.md': 'private' },
    );
    expect(renamed.changes).toEqual([{ path: `${CHAT}.instructions_file`, kind: 'hot' }]);
    expect(renamed.candidate.raw.discord.chats[0]?.instructions).toBe('private');

    const unchanged = await diffOf(() => undefined);
    expect(unchanged.changes).toEqual([]);
  });

  test('participation, globally and per Chat, and group memory', async () => {
    const global = await diffOf((config) => {
      config.discord.participation = { at_only: true, trigger_keywords: ['hey'] };
    });
    expect(global.changes).toEqual([{ path: 'discord.participation', kind: 'hot' }]);
    expect(global.candidate.raw.discord.participation).toEqual({ at_only: true, trigger_keywords: ['hey'] });

    const perChat = await diffOf(
      (config) => {
        config.discord.chats[0]!.participation = { at_only: true, attention_window_seconds: 120 };
      },
      (config) => {
        config.discord.chats[0]!.participation = { at_only: false };
      },
    );
    expect(perChat.changes.map((change) => [change.path, change.kind])).toEqual([
      [`${CHAT}.participation.at_only`, 'hot'],
      [`${CHAT}.participation.attention_window_seconds`, 'hot'],
    ]);

    const memory = await diffOf((config) => {
      config.discord.chats[0]!.group_memory = { enabled: true };
    });
    expect(memory.changes).toEqual([{ path: `${CHAT}.group_memory`, kind: 'hot' }]);
    expect(memory.candidate.raw.discord.chats[0]?.group_memory).toEqual({ enabled: true });
  });

  test("a Chat's MCP binding", async () => {
    const withServers = (config: DiscordOnlyFixtureConfig) => {
      config.mcp = {
        servers: [
          {
            alias: 'search',
            transport: 'stdio',
            command: [process.execPath, 'search-server.ts'],
            tools: ['query', 'fetch'],
            payload_max_bytes: 32768,
            result_max_bytes: 32768,
            tool_policies: [
              { name: 'query', read_only: true, timeout_seconds: 10 },
              { name: 'fetch', read_only: false, timeout_seconds: 20 },
            ],
          },
        ],
      };
    };
    const diff = await diffOf((config) => {
      config.discord.chats[0]!.mcp = [{ server: 'search', tools: ['query'] }];
    }, withServers);

    expect(diff.changes).toEqual([{ path: `${CHAT}.mcp`, kind: 'hot' }]);
    expect(diff.candidate.raw.discord.chats[0]?.mcp).toEqual([{ server: 'search', tools: ['query'] }]);
    expect(classify(`${CHAT}.mcp`)).toBe('hot');
  });
});

describe('restart-only fields stay in the file until the next start', () => {
  test.each([
    {
      label: "a Chat's timezone",
      path: `${CHAT}.timezone`,
      edit: (config: DiscordOnlyFixtureConfig) => {
        config.discord.chats[0]!.timezone = 'Asia/Tokyo';
      },
    },
    {
      label: 'mention_typing_enabled',
      path: 'discord.mention_typing_enabled',
      edit: (config: DiscordOnlyFixtureConfig) => {
        config.discord.mention_typing_enabled = false;
      },
    },
  ])('$label is reported as pending a restart and not adopted', async ({ path, edit }) => {
    const diff = await diffOf(edit);

    expect(diff.changes).toEqual([{ path, kind: 'restart' }]);
    expect(diff.candidate.raw.discord.chats[0]?.timezone).toBeUndefined();
    expect(diff.candidate.raw.discord.mention_typing_enabled).toBeUndefined();
  });

  test('every other path under discord is restart-only until it is listed', () => {
    for (const path of ['discord.something_new', `${CHAT}.something_new`, 'discord.chats']) {
      expect(classify(path), path).toBe('restart');
    }
  });
});

describe('the two sections never mix', () => {
  test('a Telegram edit and a Discord edit in one file are reported under their own sections', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'surowan-dc-both-'));
    directories.push(directory);
    const configPath = join(directory, 'config.jsonc');
    const withBoth = (edit?: (config: DiscordOnlyFixtureConfig) => void) =>
      JSON.stringify(
        {
          ...JSON.parse(testConfigJsonc(directory)),
          discord: JSON.parse(testDiscordConfigJsonc(directory, edit)).discord,
        },
        null,
        2,
      );
    await writeTestConfig(directory, configPath, withBoth());
    const active = await loadConfig(configPath);
    const nextPath = join(directory, 'next.jsonc');
    await writeTestConfig(
      directory,
      nextPath,
      JSON.stringify(
        {
          ...JSON.parse(withBoth((config) => (config.discord.bucket_window_seconds = 30))),
          telegram: { ...JSON.parse(testConfigJsonc(directory)).telegram, bucket_window_seconds: 25 },
        },
        null,
        2,
      ),
    );
    const next = await loadConfig(nextPath);

    const diff = diffConfig(
      { file: active.fileConfig, raw: active.config },
      { file: next.fileConfig, raw: next.config },
    );

    expect(diff.changes).toEqual([
      { path: 'discord.bucket_window_seconds', kind: 'hot' },
      { path: 'telegram.bucket_window_seconds', kind: 'hot' },
    ]);
    expect(diff.candidate.raw.discord.bucket_window_seconds).toBe(30);
    expect(diff.candidate.raw.telegram.bucket_window_seconds).toBe(25);
  });

  test('a Chat ID above 2^53 keeps every digit in its change path', async () => {
    const id = '9007199254740993';
    expect(Number(id)).not.toBe(BigInt(id));
    const diff = await diffOf((config) => {
      config.discord.chats.push({ id: '1122334455667788997' });
    });
    expect(diff.changes[0]?.path).toBe('discord.chats[1122334455667788997]');
    expect(kindOf(diff.changes, 'discord.chats[1122334455667788997]')).toBe('hot');
  });
});
