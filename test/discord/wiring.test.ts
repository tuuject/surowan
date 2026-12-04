/**
 * How Discord is joined to the rest of the process: the bot account each host
 * speaks as, and the fact that nothing replays history for it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { DiscordConnectionIdentity } from '../../src/adapters/local-monolith/discord/identity.ts';
import { DiscordInstanceHolder } from '../../src/adapters/local-monolith/discord/instance.ts';
import type { DiscordTransport } from '../../src/adapters/local-monolith/discord/transport.ts';
import { appState, buckets, messages, senders } from '../../src/store/schema/index.ts';
import { BOT_ID, closeConnectionFixtures, discordMessage, finish, openChain, sendCall } from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

const ID = (n: number): string => (1_200_000_000_000_000_000n + BigInt(n)).toString();

test('the Discord bot account is read from the live instance on every use', () => {
  const holder = new DiscordInstanceHolder();
  const identity = new DiscordConnectionIdentity(holder);
  const transport = {} as DiscordTransport;
  // No instance: the placeholder every host without an account presents, never another host's bot.
  expect([identity.id, identity.displayName, identity.username]).toEqual([0n, 'Playground Bot', null]);

  holder.set({ transport, token: 't', me: { id: BOT_ID, username: 'surowan', applicationId: '1100000000000000099' } });
  expect([identity.id, identity.displayName, identity.username]).toEqual([BigInt(BOT_ID), 'surowan', 'surowan']);
  // A replaced token renames the bot without anyone rebuilding the object.
  holder.set({
    transport,
    token: 'u',
    me: { id: '1100000000000000099', username: 'renamed', applicationId: '1100000000000000099' },
  });
  expect([identity.id, identity.displayName]).toEqual([1100000000000000099n, 'renamed']);
  // Another process's holder is not this one's bot.
  expect(new DiscordConnectionIdentity(new DiscordInstanceHolder()).id).toBe(0n);
  // Stopped: nothing runs, so nothing speaks as the old account.
  holder.set(undefined);
  expect([identity.id, identity.displayName, identity.username]).toEqual([0n, 'Playground Bot', null]);
});

test('a disabled or misconfigured connection keeps its last account for the panel but no longer speaks as it', async () => {
  const chain = await openChain();
  const identity = new DiscordConnectionIdentity(chain.holder);
  expect(identity.id).toBe(BigInt(BOT_ID));

  chain.manager.applyToken({ kind: 'disabled' });
  await chain.manager.whenIdle();

  // The panel's registry still names the bot it last knew...
  expect(chain.status()).toMatchObject({ status: 'disabled', bot: { id: BOT_ID } });
  // ...but the runtime identity follows the live instance, and there is none.
  expect([identity.id, identity.displayName, identity.username]).toEqual([0n, 'Playground Bot', null]);

  chain.manager.applyToken({ kind: 'unreadable', message: 'no such entry' });
  await chain.manager.whenIdle();
  expect(chain.status()).toMatchObject({ status: 'config_error', bot: { id: BOT_ID } });
  expect(identity.id).toBe(0n);
  await chain.closeChain();
});

test('each host records its own bot account, read when the message is recorded', async () => {
  // Telegram's account would be 777; Discord's is the one the Discord connection identified.
  const account = { id: BigInt(BOT_ID), displayName: 'DiscordBot', username: 'discordbot' };
  const chain = await openChain(
    {},
    {
      bot: (host) => (host === 'discord' ? account : { id: 777n, displayName: 'TelegramBot', username: 'tgbot' }),
    },
  );
  const received = new Date();
  await chain.create(discordMessage({ id: ID(1), content: 'hello', timestamp: received }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  await chain.run(invocationId, [
    // The account is renamed between the tools being built and the message being recorded.
    async () => {
      account.displayName = 'Renamed';
      return sendCall({ text: 'hi' });
    },
    finish(),
  ] as never);
  const bots = chain.store.orm.select().from(senders).where(eq(senders.isBot, true)).all();
  expect(bots).toHaveLength(1);
  expect(bots[0]).toMatchObject({
    hostKind: 'discord',
    hostSenderId: BigInt(BOT_ID),
    displayName: 'Renamed',
    username: 'discordbot',
  });
  expect(chain.store.orm.select().from(messages).where(eq(messages.sentByBot, true)).all()).toHaveLength(1);
  await chain.closeChain();
});

const SRC = join(import.meta.dirname, '..', '..', 'src');

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

const CATCH_UP_NAMES =
  /\b(finishStartupCatchUp|finishRuntimeCatchUp|ingestCatchUp|runStartupCatchUp|runRuntimeCatchUp)\b/;

test('Discord never runs catch-up: no Discord source names a catch-up entry, and starting leaves none behind', async () => {
  const discordFiles = sourceFiles(SRC).filter((file) => {
    const path = relative(SRC, file).split(sep).join('/');
    return path.startsWith('ingress/discord-ingestion/') || path.startsWith('adapters/local-monolith/discord/');
  });
  expect(discordFiles.length).toBeGreaterThan(10);
  for (const file of discordFiles) {
    expect(readFileSync(file, 'utf8'), relative(SRC, file)).not.toMatch(CATCH_UP_NAMES);
  }
  // The only callers of the catch-up entries are Telegram's own edge (and the Scheduler's pass-through).
  const callers = sourceFiles(SRC)
    .filter((file) => /\.(finishStartupCatchUp|finishRuntimeCatchUp|ingestCatchUp)\(/.test(readFileSync(file, 'utf8')))
    .map((file) => relative(SRC, file).split(sep).join('/'));
  for (const caller of callers) {
    expect(
      caller.startsWith('ingress/telegram-ingestion/') || caller === 'orchestration/scheduler/index.ts',
      caller,
    ).toBe(true);
  }

  // A running Discord connection with stored messages has made no catch-up work or marker.
  const chain = await openChain();
  await chain.create(discordMessage({ id: ID(1), content: 'while running' }));
  expect(chain.store.orm.select({ kind: buckets.kind }).from(buckets).all()).toEqual([{ kind: 'realtime' }]);
  expect(
    chain.store.orm
      .select()
      .from(appState)
      .all()
      .map((row) => row.key),
  ).not.toContain('telegram_startup_catch_up');
  await chain.closeChain();
});
