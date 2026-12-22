/**
 * Acceptance: the real `serve` process with Discord configured and Telegram
 * not.
 *
 * These run as a child process, not as an in-process assembly: the process
 * starts with a `discord` section and no `telegram` one, prints its lifecycle
 * events, serves the panel (or refuses to start when the panel is off and no IM
 * is configured) and shuts down cleanly through the same stop-request file a
 * takeover uses. A token that would reach the real Discord is never used here:
 * what is under test is the process, not the Gateway.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { reservePort, withPortRetry } from '../support/port.ts';

const directories: string[] = [];
const children: ReturnType<typeof spawn>[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill('SIGKILL');
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

interface FixtureOptions {
  /** `false` leaves the panel off, which only an IM can make useful. */
  readonly panel: boolean;
  /** The `discord` section: a token reference that resolves to nothing usable, or none at all. */
  readonly discord?: { readonly token?: { readonly jar: string } | { readonly env: string } };
  /** A Telegram section next to it, for the mixed cases. */
  readonly telegram?: { readonly token: { readonly jar: string } | { readonly env: string } };
}

async function writeConfig(options: FixtureOptions, port: number): Promise<{ configPath: string; dataDir: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-dc-serve-'));
  directories.push(directory);
  const dataDir = join(directory, 'data');
  const provider = (modelId: string) => ({
    kind: 'custom',
    base_url: 'http://127.0.0.1:9/v1',
    api: 'openai-responses',
    api_key: { env: 'DC_SERVE_AGENT_KEY' },
    models: [
      {
        id: modelId,
        name: modelId,
        reasoning: true,
        compat: { supports_developer_role: false },
        input: modelId === 'agent-model' ? ['text'] : ['text', 'image'],
        context_window: 200_000,
        max_tokens: 32_768,
        cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 },
      },
    ],
  });
  const config = {
    version: 1,
    data_dir: dataDir.replaceAll('\\', '/'),
    timezone: 'UTC',
    ...(options.telegram === undefined
      ? {}
      : {
          telegram: {
            token: options.telegram.token,
            process_bot_messages: false,
            bucket_window_seconds: 15,
            chats: [],
          },
        }),
    ...(options.discord === undefined
      ? {}
      : {
          discord: {
            ...(options.discord.token === undefined ? {} : { token: options.discord.token }),
            process_bot_messages: false,
            bucket_window_seconds: 15,
            chats: [{ id: '1122334455667788990' }],
          },
        }),
    providers: { agent: provider('agent-model'), vision: provider('vision-model') },
    agent: {
      provider: 'agent',
      model: 'agent-model',
      daily_budget: { max_tokens: 300_000 },
      thinking_level: 'off',
      system_prompt_file: 'agent-system-prompt.md',
      max_concurrency: 4,
      context_stop_ratio: 0.8,
      history_messages: 20,
      context: {
        retained_sends_target: 2,
        retained_sends_max: 3,
        hard_token_ratio: 0.6,
        ref_ttl_hours: 72,
        idle_grace_seconds: 0,
        max_wall_clock_seconds: 900,
        agent_cache_size: 8,
      },
      rate_limits: { sends_per_window: 6, window_seconds: 300, turns_per_injection: 8 },
    },
    vision: {
      provider: 'vision',
      model: 'vision-model',
      max_output_tokens: 2048,
      max_concurrency: 2,
      prompt_version: 1,
      daily_budget: { max_tokens: 200_000, max_images: 200 },
    },
    retention: { online_days: 30, backup_copies: 7 },
    paths: {
      database: join(dataDir, 'surowan.sqlite').replaceAll('\\', '/'),
      media_cache: join(dataDir, 'media').replaceAll('\\', '/'),
      backups: join(dataDir, 'backups').replaceAll('\\', '/'),
    },
    admin: { enabled: options.panel, host: '127.0.0.1', port, session_ttl_hours: 12 },
  };
  const configPath = join(directory, 'config.jsonc');
  await writeFile(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
  await writeFile(join(directory, 'agent-system-prompt.md'), 'You are a test agent.\n', { mode: 0o600 });
  return { configPath, dataDir };
}

function startServe(configPath: string, env: Readonly<Record<string, string>> = {}) {
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, '..', '..', 'src', 'cli.ts'), 'serve', '--config', configPath],
    {
      env: { ...process.env, DC_SERVE_AGENT_KEY: 'fixture-agent-key', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  children.push(child);
  const events: Record<string, unknown>[] = [];
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
    for (const line of chunk.split('\n')) {
      if (!line.startsWith('{')) {
        continue;
      }
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (typeof parsed.event === 'string') {
          events.push(parsed);
        }
      } catch {
        // Not a structured event line.
      }
    }
  });
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<number>((resolve) => {
    child.on('close', (code) => resolve(code ?? -1));
  });
  let closed = false;
  child.on('close', () => {
    closed = true;
  });
  return {
    child,
    events,
    exited,
    closed: () => closed,
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

/** Asks the process to drain through the production stop-request path. */
async function requestStop(dataDir: string): Promise<void> {
  await writeFile(join(dataDir, 'serve.stop'), `${process.pid}\n`, { mode: 0o600 });
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once `event` is logged; rejects with the process output if it exits first. */
async function waitFor(serving: ReturnType<typeof startServe>, event: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!serving.events.some((entry) => entry.event === event)) {
    if (serving.closed()) {
      throw new Error(`serve exited before ${event}\n${serving.stderr()}${serving.stdout()}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`serve did not log ${event} within ${timeoutMs}ms\n${serving.stderr()}`);
    }
    await pause(10);
  }
}

/**
 * Starts serve on a freshly reserved port, retrying once if another worker took
 * it first. A failed child is killed before the retry.
 */
async function startServing(
  options: FixtureOptions,
  ready: (serving: ReturnType<typeof startServe>) => Promise<void>,
): Promise<{ serving: ReturnType<typeof startServe>; dataDir: string }> {
  return withPortRetry(async (port) => {
    const { configPath, dataDir } = await writeConfig(options, port);
    const serving = startServe(configPath);
    try {
      await ready(serving);
    } catch (error) {
      serving.child.kill('SIGKILL');
      throw error;
    }
    return { serving, dataDir };
  });
}

test('serve with only a Discord section and no token starts the panel and stops cleanly', async () => {
  const { serving, dataDir } = await startServing({ panel: true, discord: {} }, (started) =>
    waitFor(started, 'serve_started'),
  );
  const names = serving.events.map((entry) => entry.event);
  expect(names).toContain('admin_started');
  expect(names).not.toContain('commands_registered');
  expect(names).not.toContain('discord_connected');
  // Neither IM is connected: both are disabled, neither carries a bot.
  expect(serving.events.find((entry) => entry.event === 'serve_started')).toMatchObject({
    mode: 'disabled',
    bot_id: null,
    discord_mode: 'disabled',
    discord_bot_id: null,
  });

  await requestStop(dataDir);
  expect(await serving.exited).toBe(0);
  expect(serving.stderr()).toBe('');
});

test.each([
  { label: 'no IM section at all', options: { panel: false } },
  { label: 'a Discord section without a token', options: { panel: false, discord: {} } },
  {
    label: 'a Discord token that resolves to an empty value',
    options: { panel: false, discord: { token: { env: 'DC_SERVE_EMPTY_TOKEN' } } },
  },
] as const)('serve refuses a process with neither the panel nor any IM: $label', async ({ options }) => {
  const { configPath } = await writeConfig(options, await reservePort());
  const serving = startServe(configPath, { DC_SERVE_EMPTY_TOKEN: '' });
  expect(await serving.exited).toBe(1);
  expect(serving.stderr()).toContain(
    'Surowan is useless if neither admin panel is enabled nor telegram is configured, and discord is not configured either',
  );
});

test('an unreadable Discord token is a connection state, not a reason to refuse starting', async () => {
  // Panel off and Discord configured but unreadable: the configuration error is
  // shown by the connection state, and the useless rule must not fire.
  const { serving, dataDir } = await startServing(
    {
      panel: false,
      discord: { token: { jar: 'missing-discord-entry' } },
    },
    (started) => waitFor(started, 'serve_started'),
  );
  const names = serving.events.map((entry) => entry.event);
  expect(names).not.toContain('admin_started');
  expect(serving.events.find((entry) => entry.event === 'serve_started')).toMatchObject({
    mode: 'disabled',
    discord_mode: 'config_error',
    discord_reason: 'token_unreadable',
    discord_bot_id: null,
  });

  await requestStop(dataDir);
  expect(await serving.exited).toBe(0);
  expect(serving.stderr()).toBe('');
});

test('one IM is enough: an unreadable Telegram token keeps a process with a disabled Discord alive', async () => {
  const { serving, dataDir } = await startServing(
    {
      panel: false,
      telegram: { token: { jar: 'missing-telegram-entry' } },
      discord: {},
    },
    (started) => waitFor(started, 'serve_started'),
  );
  expect(serving.events.find((entry) => entry.event === 'serve_started')).toMatchObject({
    mode: 'config_error',
    reason: 'token_unreadable',
    discord_mode: 'disabled',
  });

  await requestStop(dataDir);
  expect(await serving.exited).toBe(0);
});
