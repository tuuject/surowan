/**
 * The Discord token through the real configuration reloader into the real
 * connection manager.
 *
 * Saving a token is a hot change: the apply hands the resolved value to the
 * manager and returns, whatever the connection does next. A token that cannot
 * be read is a connection state, not a failed apply. These tests drive the
 * panel's path (write the file, apply it) and assert both what the apply
 * reports and what the connection did.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import type { DiscordConfigGateway } from '../../src/adapters/local-monolith/config/gateways.ts';
import { resolveDiscordTokenSource } from '../../src/adapters/local-monolith/discord/connection-token.ts';
import { keychainPath, updateKeychain } from '../../src/platform/keychain.ts';
import { hostIntakeSettings, resolveChatConfig } from '../../src/platform/config/index.ts';
import { standingWarnings } from '../../src/platform/warning-catalog.ts';
import { buckets, chats, conversations } from '../../src/store/schema/index.ts';
import { type Fixture, setup } from '../config/reload-fixtures.ts';
import { TEST_DISCORD_CHANNEL_ID } from '../fixtures/discord-config.ts';
import type { FixtureConfig } from '../helpers.ts';
import {
  buildManagerHarness,
  type FixtureOptions,
  type ManagerHarness,
  userOf,
  waitsForAbort,
} from './connection-fixtures.ts';

interface Deployment extends Fixture {
  readonly discord: ManagerHarness;
  /** Prepared and published token sources, as the reloader handed them over. */
  readonly published: string[];
}

const open: Deployment[] = [];
afterEach(async () => {
  for (const deployment of open.splice(0)) {
    deployment.discord.release();
    await deployment.discord.manager.shutdown();
    deployment.store.close();
  }
});

/** A Telegram + Discord deployment wired the way `serve` wires it: reloader → gateway → manager. */
async function deployment(
  options: FixtureOptions & {
    readonly token?: 'jar' | 'absent';
    /** Edits the fixture file after the Discord section was written. */
    readonly configure?: (config: FixtureConfig) => void;
  } = {},
): Promise<Deployment> {
  const delegate: { manager?: ManagerHarness['manager'] } = {};
  const published: string[] = [];
  let secrets: Fixture['secrets'] | undefined;
  const gateway: DiscordConfigGateway = {
    prepare: (candidate) => {
      if (secrets === undefined) {
        throw new Error('secrets are not ready');
      }
      return resolveDiscordTokenSource(candidate, secrets);
    },
    publish: (source) => {
      published.push(source.kind);
      delegate.manager?.applyToken(source);
    },
  };
  const fixture = await setup({
    transform: (config) => {
      config.discord = {
        ...(options.token === 'absent' ? {} : { token: { jar: 'discord' } }),
        process_bot_messages: false,
        bucket_window_seconds: 15,
        chats: [{ id: TEST_DISCORD_CHANNEL_ID }],
      };
      options.configure?.(config);
    },
    discordConfig: gateway,
  });
  secrets = fixture.secrets;
  await updateKeychain(keychainPath(fixture.configPath), {
    add: {
      discord: 'discord-secret',
      'discord-rotated': 'discord-rotated-secret',
      'discord-rotated-2': 'discord-rotated-2-secret',
      'discord-copy': 'discord-secret',
    },
  });
  const discord = buildManagerHarness(
    { store: fixture.store, configStore: fixture.configStore, secrets: fixture.secrets },
    options,
  );
  delegate.manager = discord.manager;
  await discord.manager.start(discord.hooks);
  const value = Object.assign(fixture, { discord, published }) as Deployment;
  open.push(value);
  return value;
}

test('a token saved after startup connects without a restart, and the apply does not wait for it', async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const d = await deployment({
    token: 'absent',
    user: [
      async (token) => {
        await gate;
        return userOf(token);
      },
    ],
  });
  expect(d.discord.status().status).toBe('disabled');

  await d.patch((config) => {
    config.discord!.token = { jar: 'discord' };
  });
  const result = await d.reloader.reloadFromFile();

  // The apply returned while Discord is still being checked.
  expect(result).toMatchObject({ ok: true });
  expect(result.ok && result.applied).toContain('discord.token');
  expect(d.discord.status().status).toBe('disabled');
  expect(d.discord.readiness.isReady()).toBe(false);

  release?.();
  await d.discord.manager.whenIdle();
  expect(d.discord.status()).toMatchObject({ status: 'connected' });
  expect(d.discord.links).toHaveLength(1);
  expect(d.discord.links[0]?.token).toBe('discord-secret');
  expect(d.reloader.status().lastError).toBeNull();
});

test('clearing the token disables Discord, drops the connection and raises no warning', async () => {
  const d = await deployment();
  expect(d.discord.status().status).toBe('connected');

  await d.patch((config) => {
    delete config.discord!.token;
  });
  const result = await d.reloader.reloadFromFile();
  await d.discord.manager.whenIdle();

  expect(result).toMatchObject({ ok: true });
  expect(d.discord.status().status).toBe('disabled');
  expect(d.discord.links[0]?.gateway.destroyed).toBe(true);
  expect(
    standingWarnings(d.configStore.current().config, d.discord.connections).filter((w) =>
      w.code.startsWith('discord_'),
    ),
  ).toEqual([]);
});

test('replacing the token stops the old instance before the new one connects', async () => {
  const stoppedBefore: boolean[] = [];
  const d = await deployment({
    user: [
      async (token) => userOf(token),
      async (token) => {
        stoppedBefore.push(open.at(-1)?.discord.links[0]?.gateway.destroyed ?? false);
        return userOf(token);
      },
    ],
  });

  await d.patch((config) => {
    config.discord!.token = { jar: 'discord-rotated' };
  });
  expect((await d.reloader.reloadFromFile()).ok).toBe(true);
  await d.discord.manager.whenIdle();

  expect(stoppedBefore).toEqual([true]);
  expect(d.discord.links.map((link) => link.token)).toEqual(['discord-secret', 'discord-rotated-secret']);
  expect(d.discord.status()).toMatchObject({ status: 'connected', bot: { id: userOf('discord-rotated-secret').id } });
});

test('another SecretRef that resolves to the same value does not reconnect', async () => {
  const d = await deployment();

  await d.patch((config) => {
    config.discord!.token = { jar: 'discord-copy' };
  });
  const result = await d.reloader.reloadFromFile();
  await d.discord.manager.whenIdle();

  expect(result).toMatchObject({ ok: true });
  expect(d.discord.links).toHaveLength(1);
  expect(d.discord.links[0]?.gateway.destroyed).toBe(false);
  expect(d.discord.status().status).toBe('connected');
});

test('rotating the keychain entry alone reconnects although the file did not change', async () => {
  const d = await deployment();

  await updateKeychain(keychainPath(d.configPath), { replace: { discord: 'rotated-discord-secret' } });
  const result = await d.reloader.reloadFromFile();
  await d.discord.manager.whenIdle();

  expect(result).toMatchObject({ ok: true });
  expect(d.discord.links.map((link) => link.token)).toEqual(['discord-secret', 'rotated-discord-secret']);
  expect(d.discord.links[0]?.gateway.destroyed).toBe(true);
  // And an apply with neither file nor keychain movement does nothing more.
  expect((await d.reloader.reloadFromFile()).ok).toBe(true);
  await d.discord.manager.whenIdle();
  expect(d.discord.links).toHaveLength(2);
});

test('a SecretRef that cannot be read is a connection state while the apply itself succeeds', async () => {
  const d = await deployment();

  await d.patch((config) => {
    config.discord!.token = { env: 'SUROWAN_TEST_MISSING_DISCORD_TOKEN' };
  });
  const result = await d.reloader.reloadFromFile();
  await d.discord.manager.whenIdle();

  expect(result.ok).toBe(true);
  expect(d.reloader.status().lastError).toBeNull();
  expect(d.discord.status()).toMatchObject({ status: 'config_error', reason: 'token_unreadable' });
  expect(d.discord.links[0]?.gateway.destroyed).toBe(true);
  expect(d.published.at(-1)).toBe('unreadable');
  // Fixing the reference brings Discord back, again without a restart.
  await d.patch((config) => {
    config.discord!.token = { jar: 'discord' };
  });
  expect((await d.reloader.reloadFromFile()).ok).toBe(true);
  await d.discord.manager.whenIdle();
  expect(d.discord.status().status).toBe('connected');
});

test('two applies in a row: the later token wins and the earlier attempt is abandoned', async () => {
  const d = await deployment({
    sleep: waitsForAbort,
    user: [
      async (token) => userOf(token),
      (token, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error(`${token} abandoned`)), { once: true });
        }),
      async (token) => userOf(token),
    ],
  });

  await d.patch((config) => {
    config.discord!.token = { jar: 'discord-rotated' };
  });
  expect((await d.reloader.reloadFromFile()).ok).toBe(true);
  await d.patch((config) => {
    config.discord!.token = { jar: 'discord-rotated-2' };
  });
  expect((await d.reloader.reloadFromFile()).ok).toBe(true);
  await d.discord.manager.whenIdle();

  expect(d.discord.status()).toMatchObject({ status: 'connected', bot: { id: userOf('discord-rotated-2-secret').id } });
  expect(d.discord.holder.current?.token).toBe('discord-rotated-2-secret');
  const abandoned = d.discord.links.find((link) => link.token === 'discord-rotated-secret');
  expect(abandoned?.gateway.connectCalls ?? 0).toBe(0);
});

test('a hot Telegram edit and an unchanged Discord section leave the connection alone', async () => {
  const d = await deployment();

  await d.patch((config) => {
    config.telegram.bucket_window_seconds = 25;
  });
  const result = await d.reloader.reloadFromFile();

  expect(result.ok && result.applied).toEqual(['telegram.bucket_window_seconds']);
  expect(d.discord.links).toHaveLength(1);
  expect(d.discord.status().status).toBe('connected');
  // The published sources are only ever handed over on change, but the manager
  // would ignore a repeated one anyway.
  expect(new Set(d.published)).toEqual(new Set(['token']));
});

test('the Bucket timing of Discord is hot and only the next Bucket reads it', async () => {
  const d = await deployment();
  // A Bucket already collecting carries the timing it opened with, in its own row.
  const stamp = new Date().toISOString();
  d.store.orm
    .insert(chats)
    .values({
      id: 700n,
      hostKind: 'discord',
      hostChatId: BigInt(TEST_DISCORD_CHANNEL_ID),
      canonicalChatId: BigInt(TEST_DISCORD_CHANNEL_ID),
      type: 'group',
      updatedAt: stamp,
    })
    .run();
  d.store.orm.insert(conversations).values({ id: 700n, chatId: 700n, createdAt: stamp, updatedAt: stamp }).run();
  d.store.orm
    .insert(buckets)
    .values({
      id: 700n,
      conversationId: 700n,
      state: 'collecting',
      kind: 'realtime',
      firstReceivedAt: stamp,
      deadlineAt: stamp,
      windowSeconds: 15n,
      maxSeconds: 15n,
      bumpSeconds: 0n,
      createdAt: stamp,
      updatedAt: stamp,
    })
    .run();
  const before = hostIntakeSettings(d.configStore.current().config, 'discord').bucketTiming;

  await d.patch((config) => {
    config.discord!.bucket_window_seconds = 40;
    config.discord!.bucket_max_seconds = 80;
  });
  const result = await d.reloader.reloadFromFile();

  expect(result.ok && result.applied).toEqual(['discord.bucket_max_seconds', 'discord.bucket_window_seconds']);
  const after = hostIntakeSettings(d.configStore.current().config, 'discord').bucketTiming;
  expect(before).toMatchObject({ windowSeconds: 15 });
  expect(after).toMatchObject({ windowSeconds: 40, maxSeconds: 80 });
  // Telegram's own timing did not move with it.
  expect(hostIntakeSettings(d.configStore.current().config, 'telegram').bucketTiming).toMatchObject({
    windowSeconds: 15,
  });
  // The Bucket that was already collecting keeps what it opened with.
  const open = d.store.orm.select().from(buckets).where(eq(buckets.id, 700n)).get();
  expect(open).toMatchObject({ windowSeconds: 15n, maxSeconds: 15n });
});

test('a channel added to the file is allowed at once, and a removed one is not, with its data kept', async () => {
  const d = await deployment();
  const second = 1122334455667788991n;
  const allowed = (id: bigint) =>
    resolveChatConfig(d.configStore.current().config, d.store.orm, { hostKind: 'discord', hostChatId: id }) !==
    undefined;
  expect(allowed(second)).toBe(false);

  await d.patch((config) => {
    config.discord!.chats.push({ id: second.toString() });
  });
  const added = await d.reloader.reloadFromFile();
  expect(added.ok && added.applied).toEqual([`discord.chats[${second}]`]);
  expect(allowed(second)).toBe(true);
  expect(allowed(BigInt(TEST_DISCORD_CHANNEL_ID))).toBe(true);

  // A Chat that had history keeps it when it leaves the allowlist.
  const stamp = new Date().toISOString();
  d.store.orm
    .insert(chats)
    .values({
      id: 701n,
      hostKind: 'discord',
      hostChatId: second,
      canonicalChatId: second,
      type: 'group',
      updatedAt: stamp,
    })
    .run();
  await d.patch((config) => {
    config.discord!.chats = config.discord!.chats.filter((chat) => chat.id !== second.toString());
  });
  const removed = await d.reloader.reloadFromFile();
  expect(removed.ok && removed.applied).toEqual([`discord.chats[${second}]`]);
  expect(allowed(second)).toBe(false);
  expect(allowed(BigInt(TEST_DISCORD_CHANNEL_ID))).toBe(true);
  expect(d.store.orm.select().from(chats).where(eq(chats.id, 701n)).all()).toHaveLength(1);
});

test('a command token whose executable is missing is a token_unreadable state, not a failed apply', async () => {
  const d = await deployment();
  expect(d.discord.status().status).toBe('connected');

  await d.patch((config) => {
    config.discord!.token = { command: ['surowan-no-such-executable', 'secret-argument'] };
  });
  const result = await d.reloader.reloadFromFile();
  await d.discord.manager.whenIdle();

  // The apply goes through and the connection reports the broken reference.
  expect(result).toMatchObject({ ok: true });
  expect(d.published).toContain('unreadable');
  expect(d.discord.status()).toMatchObject({ status: 'config_error', reason: 'token_unreadable' });
  expect(d.discord.links[0]?.gateway.destroyed).toBe(true);
  expect(d.reloader.status().lastError).toBeNull();
  expect(JSON.stringify(d.discord.events)).not.toContain('secret-argument');
});

test('removing the whole discord section disconnects the bot even though its timing no longer fits the idle grace', async () => {
  const d = await deployment({
    configure: (config) => {
      // Both windows are short enough for the grace; Discord's drop back to the default once its section is gone.
      config.telegram!.bucket_window_seconds = 5;
      config.discord!.bucket_window_seconds = 5;
      config.discord!.mention_typing_enabled = false;
      config.agent!.context!.idle_grace_seconds = 10;
    },
  });
  expect(d.discord.status().status).toBe('connected');

  await d.patch((config) => {
    delete config.discord;
  });
  const result = await d.reloader.reloadFromFile();
  await d.discord.manager.whenIdle();

  // The hot token drops with the section; the restart-only values stay pending.
  expect(result).toMatchObject({ ok: true });
  expect(result.ok && result.applied).toContain('discord.token');
  expect(result.ok && result.restartRequired).toContain('discord.mention_typing_enabled');
  expect(d.discord.status().status).toBe('disabled');
  expect(d.discord.links[0]?.gateway.destroyed).toBe(true);
  expect(d.discord.readiness.isReady()).toBe(false);
  expect(d.reloader.status().lastError).toBeNull();
});
