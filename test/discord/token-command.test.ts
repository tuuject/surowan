/**
 * A bot token read through a command SecretRef.
 *
 * A command that cannot run, fails, prints too much or prints nothing is an
 * expected condition of a configuration file, not a crash: the host reports
 * `token_unreadable` (or stays disabled for empty output) and the process
 * keeps serving the rest. The message that survives names the failure and
 * nothing of the command line or its output, since both may carry the secret.
 * The same shared resolver serves Telegram, so both hosts are covered.
 */
import { afterEach, expect, test, vi } from 'vitest';
import { resolveDiscordTokenSource } from '../../src/adapters/local-monolith/discord/connection-token.ts';
import { resolveTelegramTokenSource } from '../../src/adapters/local-monolith/telegram/connection-token.ts';
import type { RawConfig, SecretRef } from '../../src/platform/config/index.ts';
import { resolveImTokenSource } from '../../src/platform/im-token.ts';
import { SecretStore } from '../../src/platform/secrets.ts';

const SECRET_MARKER = 'argv-marker-should-not-leak';

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};
process.on('unhandledRejection', onUnhandled);
afterEach(() => {
  unhandled.length = 0;
  vi.restoreAllMocks();
});

const node = (script: string): SecretRef => ({ command: [process.execPath, '-e', script] });

test('a command that cannot be started is an unreadable token and its argv stays out of the message', async () => {
  const source = await resolveImTokenSource(
    { command: [`no-such-executable-${SECRET_MARKER}`, 'argument'] },
    new SecretStore(),
  );

  expect(source.kind).toBe('unreadable');
  expect(JSON.stringify(source)).not.toContain(SECRET_MARKER);
  expect(JSON.stringify(source)).not.toContain('argument');
  // The rejection of the process promise is consumed from the moment of spawning.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(unhandled).toEqual([]);
});

test('a command that exits non-zero is an unreadable token without its output', async () => {
  const source = await resolveImTokenSource(
    node(`process.stdout.write('${SECRET_MARKER}'); process.exit(3)`),
    new SecretStore(),
  );

  expect(source.kind).toBe('unreadable');
  expect(JSON.stringify(source)).not.toContain(SECRET_MARKER);
});

test('a command whose output is too large is an unreadable token without its output', async () => {
  const source = await resolveImTokenSource(
    node(`process.stdout.write('${SECRET_MARKER}'.repeat(2000))`),
    new SecretStore(),
  );

  expect(source.kind).toBe('unreadable');
  expect(JSON.stringify(source)).not.toContain(SECRET_MARKER);
});

test('a command whose output is not text is an unreadable token', async () => {
  const source = await resolveImTokenSource(
    node(`process.stdout.write(Buffer.from([0xff, 0xfe, 0xfd]))`),
    new SecretStore(),
  );

  expect(source.kind).toBe('unreadable');
});

test('a command with empty output keeps the host disabled', async () => {
  expect(await resolveImTokenSource(node(''), new SecretStore())).toEqual({ kind: 'disabled' });
  expect(await resolveImTokenSource(node('console.log()'), new SecretStore())).toEqual({
    kind: 'disabled',
  });
});

test('a command that prints a token resolves it', async () => {
  const source = await resolveImTokenSource(node("console.log('real-token-value')"), new SecretStore());

  expect(source).toEqual({ kind: 'token', token: 'real-token-value' });
});

test('both hosts read their own token field through the same rules', async () => {
  const config = {
    telegram: { token: { command: [`no-such-executable-${SECRET_MARKER}`] } },
    discord: { token: { command: [`no-such-executable-${SECRET_MARKER}`] } },
  } as unknown as RawConfig;
  const secrets = new SecretStore();

  const [telegram, discord] = await Promise.all([
    resolveTelegramTokenSource(config, secrets),
    resolveDiscordTokenSource(config, secrets),
  ]);

  expect(telegram.kind).toBe('unreadable');
  expect(discord.kind).toBe('unreadable');
  expect(JSON.stringify([telegram, discord])).not.toContain(SECRET_MARKER);
});
