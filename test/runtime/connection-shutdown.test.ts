/**
 * The order in which the serve process stops its IM connections.
 *
 * Telegram's polling stop can wait for two budgets in a row; Discord's Gateway
 * close must not queue behind them, and a connection that reports a failure
 * must not cost the rest of the cleanup (scheduler drain, store close).
 */
import { afterEach, expect, test, vi } from 'vitest';
import { stopServeConnections } from '../../src/adapters/local-monolith/runtime/support.ts';
import { SecretStore } from '../../src/platform/secrets.ts';

afterEach(() => vi.restoreAllMocks());

const connection = (shutdown: () => Promise<void>) => ({ shutdown }) as never;

test('both connections start stopping together, and the stop waits for both', async () => {
  const log: string[] = [];
  let finishTelegram: () => void = () => undefined;
  const telegram = connection(async () => {
    log.push('telegram:start');
    await new Promise<void>((resolve) => {
      finishTelegram = resolve;
    });
    log.push('telegram:end');
  });
  const discord = connection(async () => {
    log.push('discord:start');
    log.push('discord:end');
  });

  const stopped = stopServeConnections({ telegramConnection: telegram, discordConnection: discord }, new SecretStore());
  await Promise.resolve();

  // Discord's teardown began while Telegram was still stopping.
  expect(log).toEqual(['telegram:start', 'discord:start', 'discord:end']);
  let settled = false;
  void stopped.then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(settled).toBe(false);

  finishTelegram();
  await stopped;
  expect(log).toEqual(['telegram:start', 'discord:start', 'discord:end', 'telegram:end']);
});

test('a connection whose stop fails is logged redacted and the stop of the other one is still awaited', async () => {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
  const secrets = new SecretStore();
  secrets.remember('very-secret-token-value');
  let discordDone = false;
  const telegram = connection(async () => {
    throw new Error('polling failed with very-secret-token-value');
  });
  const discord = connection(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    discordDone = true;
  });

  await stopServeConnections({ telegramConnection: telegram, discordConnection: discord }, secrets);

  expect(discordDone).toBe(true);
  const failure = lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((entry) => entry.event === 'shutdown_connection_failed');
  expect(failure).toMatchObject({ host: 'telegram' });
  expect(JSON.stringify(failure)).not.toContain('very-secret-token-value');
});

test('a process without a connection of either kind stops without error', async () => {
  await expect(stopServeConnections({}, new SecretStore())).resolves.toBeUndefined();
});
