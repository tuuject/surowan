/**
 * The standing warnings of the Discord host: the text limit a message can never
 * exceed there, and the two connection conditions (network and configuration),
 * which the panel words by reason. They follow the active configuration and the
 * live connection state and keep no history.
 */
import { afterAll, expect, test } from 'vitest';
import type { RawConfig } from '../src/platform/config/index.ts';
import { ImConnectionRegistry } from '../src/platform/im-connection.ts';
import { standingWarnings } from '../src/platform/warning-catalog.ts';
import { cleanupSchemaDirectories, openStore } from './schema/fixtures.ts';

afterAll(cleanupSchemaDirectories);

const NOW = new Date('2026-10-23T12:00:00.000Z');
const SINCE = '2026-10-23T11:00:00.000Z';

async function baseline(): Promise<RawConfig> {
  const { store, loaded } = await openStore();
  store.close();
  return loaded.config;
}

const withDiscord = (config: RawConfig, textLength: number | undefined, discord: Partial<RawConfig['discord']> = {}) =>
  ({
    ...config,
    agent: {
      ...config.agent,
      ...(textLength === undefined ? { send_max_text_length: undefined } : { send_max_text_length: textLength }),
    },
    discord: { ...config.discord, token: { jar: 'discord' }, ...discord },
  }) as RawConfig;

const codes = (config: RawConfig, connections = new ImConnectionRegistry()) =>
  standingWarnings(config, connections, NOW).map((warning) => warning.code);

test('a text limit above what Discord accepts warns, with the configured value and the limit', async () => {
  const config = await baseline();
  const warnings = standingWarnings(withDiscord(config, 4096), new ImConnectionRegistry(), NOW);
  expect(warnings).toEqual([
    expect.objectContaining({
      kind: 'standing',
      code: 'discord_send_max_text_length',
      category: 'runtime',
      severity: 'warning',
      variables: { configured: 4096, limit: 2000 },
    }),
  ]);
  expect(codes(withDiscord(config, 2001))).toEqual(['discord_send_max_text_length']);
});

test('the text limit warning appears only when Discord is configured and the value is set above 2000', async () => {
  const config = await baseline();
  // At or below Discord's own limit there is nothing to warn about.
  expect(codes(withDiscord(config, 2000))).toEqual([]);
  expect(codes(withDiscord(config, 1))).toEqual([]);
  // Unset follows each host's own limit, so it never warns.
  expect(codes(withDiscord(config, undefined))).toEqual([]);
  // A Telegram-only deployment may use the whole range: 4096 is Telegram's own limit.
  const telegramOnly = { ...config, agent: { ...config.agent, send_max_text_length: 4096 } } as RawConfig;
  expect(codes(telegramOnly)).toEqual([]);
  // Channels alone (a token supplied some other way) still mean Discord is in use.
  const channelsOnly = {
    ...telegramOnly,
    discord: { ...telegramOnly.discord, chats: [{ id: '1122334455667788990', instructions: '' }] },
  } as RawConfig;
  expect(codes(channelsOnly)).toEqual(['discord_send_max_text_length']);
});

test('a Discord connection that cannot run is a standing warning, by the reason its state gives', async () => {
  const config = withDiscord(await baseline(), undefined);
  const connections = new ImConnectionRegistry();

  connections.set('discord', { status: 'network_error', since: SINCE });
  expect(standingWarnings(config, connections, NOW)).toEqual([
    expect.objectContaining({ code: 'discord_network_error', severity: 'warning', variables: {} }),
  ]);

  for (const reason of ['unauthorized', 'token_unreadable', 'intent_missing', 'gateway_refused'] as const) {
    connections.set('discord', { status: 'config_error', reason, since: SINCE });
    expect(standingWarnings(config, connections, NOW)).toEqual([
      expect.objectContaining({ code: 'discord_config_error', severity: 'critical', variables: { reason } }),
    ]);
  }

  // Telegram's own failure and Discord's do not stand in for one another.
  connections.set('discord', { status: 'disabled', since: SINCE });
  connections.set('telegram', { status: 'network_error', since: SINCE });
  expect(codes(config, connections)).toEqual(['telegram_network_error']);
  // A disabled Discord is a choice, and a healthy one has nothing to say.
  connections.set('telegram', { status: 'disabled', since: SINCE });
  expect(codes(config, connections)).toEqual([]);
  connections.set('discord', {
    status: 'connected',
    since: SINCE,
    bot: { id: '1100000000000000099', username: 'bot' },
  });
  expect(codes(config, connections)).toEqual([]);
});
