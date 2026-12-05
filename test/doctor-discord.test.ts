/**
 * The doctor's Discord probe against a fake of the two REST reads it makes. It
 * has to tell three states apart (no token: skip; a token that resolves: probe
 * it; a token that cannot be read: a configuration error), fail on a token
 * Discord rejects or an application without the Message Content intent, and
 * report what only the Developer Portal can fix as hints.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationFlags } from 'discord-api-types/v10';
import { afterEach, expect, test } from 'vitest';
import { loadConfig } from '../src/adapters/local-monolith/config/index.ts';
import {
  type DiscordApplicationInfo,
  type DiscordProbeApi,
  hasMessageContentIntent,
} from '../src/adapters/local-monolith/discord/probe.ts';
import { probeDoctorDiscord, resolveDoctorDiscord } from '../src/doctor/discord.ts';
import { SecretStore } from '../src/platform/secrets.ts';
import { testDiscordConfigJsonc } from './fixtures/discord-config.ts';
import { testConfigJsonc, writeTestConfig } from './helpers.ts';

const directories: string[] = [];
const ENV_NAME = 'SUROWAN_TEST_DOCTOR_DISCORD_TOKEN';

afterEach(async () => {
  delete process.env[ENV_NAME];
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

async function configured(edit?: (discord: Record<string, unknown>) => void) {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-doctor-discord-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    configPath,
    testDiscordConfigJsonc(directory, (config) => {
      edit?.(config.discord as unknown as Record<string, unknown>);
    }),
  );
  return await loadConfig(configPath);
}

const APPLICATION: DiscordApplicationInfo = {
  id: '1100000000000000002',
  flags: ApplicationFlags.GatewayMessageContentLimited,
  interactionsEndpointUrl: null,
};

/** A fake of the two reads, recording what it was asked and with which token. */
function fakeApi(application: Partial<DiscordApplicationInfo> = {}, failure?: Error) {
  const calls: string[] = [];
  const tokens: string[] = [];
  const create = (token: string): DiscordProbeApi => {
    tokens.push(token);
    return {
      getCurrentUser: async () => {
        calls.push('user');
        if (failure !== undefined) {
          throw failure;
        }
        return { id: '1100000000000000001', username: 'surowan' };
      },
      getCurrentApplication: async () => {
        calls.push('application');
        return { ...APPLICATION, ...application };
      },
    };
  };
  return { create, calls, tokens };
}

test('a discord section without a token is skipped, like Telegram without one', async () => {
  const loaded = await configured((discord) => {
    delete discord.token;
  });
  const source = await resolveDoctorDiscord(loaded.config, new SecretStore());
  expect(source).toEqual({ kind: 'disabled' });
  const api = fakeApi();
  expect(await probeDoctorDiscord(source, api.create)).toEqual({ status: 'disabled', hints: [] });
  expect(api.calls).toEqual([]);
});

test('a config with no discord section at all is skipped too', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-doctor-discord-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  // `testConfigJsonc` is Telegram's: it has no `discord` section, which resolves to the defaults.
  await writeTestConfig(directory, configPath, testConfigJsonc(directory));
  const loaded = await loadConfig(configPath);
  expect(loaded.config.discord.token).toBeUndefined();
  expect(await resolveDoctorDiscord(loaded.config, new SecretStore())).toEqual({ kind: 'disabled' });
});

test('a resolvable token is handed to the probe, and an unreadable one is a configuration error', async () => {
  process.env[ENV_NAME] = 'doctor-discord-token';
  const loaded = await configured((discord) => {
    discord.token = { env: ENV_NAME };
  });
  await expect(resolveDoctorDiscord(loaded.config, new SecretStore())).resolves.toEqual({
    kind: 'token',
    token: 'doctor-discord-token',
  });

  delete process.env[ENV_NAME];
  await expect(resolveDoctorDiscord(loaded.config, new SecretStore())).rejects.toThrow(
    `Discord token cannot be read: Secret environment variable is not set: ${ENV_NAME}`,
  );
});

test('the probe reports the bot, the application and the intent, with the standing hints', async () => {
  const api = fakeApi();
  const report = await probeDoctorDiscord({ kind: 'token', token: 'fake-token' }, api.create);

  expect(report).toMatchObject({
    status: 'connected',
    botId: '1100000000000000001',
    botUsername: 'surowan',
    applicationId: '1100000000000000002',
    messageContentIntent: true,
    interactionsEndpointUrlSet: false,
  });
  expect(api.tokens).toEqual(['fake-token']);
  // The token check runs before the application read, so a bad token never gets as far as the second call.
  expect(api.calls).toEqual(['user', 'application']);
  const hints = report.hints.join('\n');
  expect(hints).toContain('Interactions Endpoint URL');
  expect(hints).toContain('Read Message History');
  expect(report.hints).toHaveLength(3);
});

test('either message-content flag counts as the intent, and neither fails the doctor', async () => {
  expect(hasMessageContentIntent(ApplicationFlags.GatewayMessageContent)).toBe(true);
  expect(hasMessageContentIntent(ApplicationFlags.GatewayMessageContentLimited)).toBe(true);
  expect(hasMessageContentIntent(ApplicationFlags.GatewayPresence | ApplicationFlags.GatewayGuildMembers)).toBe(false);
  expect(hasMessageContentIntent(0)).toBe(false);

  const approved = fakeApi({ flags: ApplicationFlags.GatewayMessageContent });
  await expect(probeDoctorDiscord({ kind: 'token', token: 't' }, approved.create)).resolves.toMatchObject({
    messageContentIntent: true,
  });

  const missing = fakeApi({ flags: ApplicationFlags.GatewayGuildMembers });
  await expect(probeDoctorDiscord({ kind: 'token', token: 't' }, missing.create)).rejects.toThrow(
    /no Message Content intent.*Privileged Gateway Intents/,
  );
});

test('an Interactions Endpoint URL is named in the hints without failing the run', async () => {
  const api = fakeApi({ interactionsEndpointUrl: 'https://example.test/interactions' });
  const report = await probeDoctorDiscord({ kind: 'token', token: 't' }, api.create);
  expect(report).toMatchObject({ status: 'connected', interactionsEndpointUrlSet: true });
  expect(report.hints[0]).toContain('no command will reach this service until it is cleared');
  // The URL itself is the operator's: the report says it is set, not what it is.
  expect(JSON.stringify(report)).not.toContain('example.test');
});

test('a token Discord rejects fails the probe with the reason, and the application is never read', async () => {
  const api = fakeApi({}, new Error('401: Unauthorized'));
  await expect(probeDoctorDiscord({ kind: 'token', token: 'bad' }, api.create)).rejects.toThrow('401: Unauthorized');
  expect(api.calls).toEqual(['user']);
});
