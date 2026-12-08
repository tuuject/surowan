/**
 * `/api/<host>/bot-messages`: whether other bots' messages are processed, saved
 * from the Telegram and Discord pages and hot-applied through the production
 * publish hook, with a real scheduler running the invocations it stops.
 *
 * Ways this can fail, each pinned below:
 * - the field stays restart-only: the file changes, `restart_required` lists it,
 *   and intake keeps dropping other bots until a restart;
 * - an invocation started under the previous policy keeps answering;
 * - one host's change stops the other host's runs, or a Playground room's;
 * - a write that changes nothing (the saved value, or the default of a missing
 *   section) rewrites the file or stops runs;
 * - a malformed body, or a missing or stale revision, writes the file;
 * - a programmatic credential cannot reach the route the CLI and MCP mirror.
 */
import { eq } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import {
  BOT_MESSAGES_CHANGED_REASON,
  publishBotMessagePolicy,
} from '../../src/adapters/local-monolith/runtime/bot-messages.ts';
import { BucketScheduler, type InvocationHandler } from '../../src/orchestration/scheduler/index.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import type { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import {
  buckets,
  chats,
  conversations,
  invocationBuckets,
  invocations,
  messages,
} from '../../src/store/schema/index.ts';
import { CHAT_ID } from '../config/reload-fixtures.ts';
import { seedPlaygroundRoom } from '../fixtures/playground-room.ts';
import { afterThisTest } from '../helpers.ts';
import { seedChat } from '../memo/fixtures.ts';
import { DISCORD_SECTION, fileDiscord, put, started } from './discord-fixtures.ts';
import { readJson } from './fixtures.ts';

const CHANNEL_ID = '1122334455667788990';

function seedDiscordChannel(store: SqliteStore): bigint {
  const now = new Date().toISOString();
  const chat = store.orm
    .insert(chats)
    .values({
      hostKind: 'discord',
      hostChatId: BigInt(CHANNEL_ID),
      canonicalChatId: BigInt(CHANNEL_ID),
      type: 'group',
      updatedAt: now,
    })
    .returning({ id: chats.id })
    .get();
  if (chat === undefined) {
    throw new Error('discord chat insert returned no row');
  }
  const conversation = store.orm
    .insert(conversations)
    .values({ chatId: chat.id, messageThreadId: 0n, createdAt: now, updatedAt: now })
    .returning({ id: conversations.id })
    .get();
  if (conversation === undefined) {
    throw new Error('discord conversation insert returned no row');
  }
  return conversation.id;
}

/** A queued batch and its invocation, ready for the scheduler's next pass. */
function queueRun(store: SqliteStore, conversationId: bigint): bigint {
  const now = new Date().toISOString();
  const bucket = store.orm
    .insert(buckets)
    .values({ conversationId, state: 'queued', firstReceivedAt: now, deadlineAt: now, createdAt: now, updatedAt: now })
    .returning({ id: buckets.id })
    .get();
  if (bucket === undefined) {
    throw new Error('bucket insert returned no row');
  }
  const invocation = store.orm
    .insert(invocations)
    .values({
      bucketId: bucket.id,
      conversationId,
      state: 'queued',
      configHash: 'test',
      promptVersion: 1n,
      createdAt: now,
    })
    .returning({ id: invocations.id })
    .get();
  if (invocation === undefined) {
    throw new Error('invocation insert returned no row');
  }
  store.orm
    .insert(invocationBuckets)
    .values({ invocationId: invocation.id, bucketId: bucket.id, attachedAt: now, injectedAt: now })
    .run();
  return invocation.id;
}

/**
 * A panel whose publish hook is the production one, over a real scheduler
 * whose handler holds each run open until it is aborted or released, and
 * reports the reason the scheduler aborted it with.
 */
async function panelWithRuns(options: { readonly discord?: typeof DISCORD_SECTION | null } = {}) {
  const aborts: { ids: readonly bigint[]; reason: string }[] = [];
  const reasons = new Map<bigint, string>();
  const release = Promise.withResolvers<void>();
  const handler: InvocationHandler = async (id, _snapshot, signal) => {
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
      void release.promise.then(() => resolve());
    });
    if (signal.aborted) {
      const reason = signal.reason instanceof Error ? signal.reason.message : String(signal.reason);
      reasons.set(id, reason);
      return { state: 'aborted', reason };
    }
    return { state: 'completed', reason: 'done' };
  };
  let scheduler: BucketScheduler | undefined;
  let previous: RawConfig | undefined;
  const p = await started({
    discord:
      options.discord === null
        ? null
        : (options.discord ?? { ...structuredClone(DISCORD_SECTION), chats: [{ id: CHANNEL_ID }] }),
    onPublished: () => {
      const next = p.fixture.configStore.current().config;
      if (previous === undefined) {
        throw new Error('published before the fixture recorded its starting configuration');
      }
      publishBotMessagePolicy(
        p.fixture.store.orm,
        (ids, reason) => {
          aborts.push({ ids, reason });
          return scheduler?.abortInvocations(ids, reason) ?? 0;
        },
        previous,
        next,
      );
      previous = next;
    },
  });
  previous = p.fixture.configStore.current().config;
  scheduler = new BucketScheduler(p.fixture.store, p.fixture.configStore, handler);
  const running = scheduler;
  afterThisTest(
    async () => {
      release.resolve();
      await running.stop(0);
    },
    () => undefined,
  );
  const state = (id: bigint) =>
    p.fixture.store.orm.select({ state: invocations.state }).from(invocations).where(eq(invocations.id, id)).get()
      ?.state;
  return { p, scheduler: running, aborts, reasons, release, state };
}

test('turning bot messages on for Telegram applies at once and stops only the running Telegram invocations', async () => {
  const { p, scheduler, aborts, reasons, state } = await panelWithRuns();
  const telegram = seedChat(p.fixture.store, BigInt(CHAT_ID));
  const discordConversation = seedDiscordChannel(p.fixture.store);
  const telegramRun = queueRun(p.fixture.store, telegram.conversationId);
  const discordRun = queueRun(p.fixture.store, discordConversation);
  scheduler.start();
  await vi.waitFor(() => {
    expect(state(telegramRun)).toBe('running');
    expect(state(discordRun)).toBe('running');
  });
  // Seeded after start, which recovers stale rows: a room run the scheduler does not own.
  const room = seedPlaygroundRoom(p.fixture.store);

  const otherBot = (updateId: number, messageId: number) =>
    p.fixture.ingestion.ingest({
      update_id: updateId,
      message: {
        message_id: messageId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: CHAT_ID, type: 'supergroup', title: 'Group' },
        from: { id: 555, is_bot: true, first_name: 'Other' },
        text: `beep ${messageId}`,
      },
    } as Parameters<typeof p.fixture.ingestion.ingest>[0]);
  const storedBotMessages = () =>
    p.fixture.store.orm.select({ id: messages.id }).from(messages).where(eq(messages.chatId, telegram.chatId)).all()
      .length;
  otherBot(1, 41);
  expect(storedBotMessages()).toBe(0);

  const before = await readJson(await p.call('/telegram'));
  expect(before.process_bot_messages).toEqual({ saved: false, active: false });
  const response = await p.call('/telegram/bot-messages', put(before.revision, { process_bot_messages: true }));
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body).toMatchObject({
    process_bot_messages: { saved: true, active: true },
    apply: { applied: ['telegram.process_bot_messages'], restart_required: [] },
  });
  expect(body.revision).not.toBe(before.revision);
  expect((JSON.parse(await p.configText()) as { telegram: Record<string, unknown> }).telegram).toMatchObject({
    process_bot_messages: true,
  });
  expect(p.fixture.configStore.current().config.telegram.process_bot_messages).toBe(true);
  expect(p.fixture.configStore.current().config.discord.process_bot_messages).toBe(false);

  // The Telegram run is stopped with the policy reason; the Discord run and the room run go on.
  expect(aborts).toEqual([{ ids: [telegramRun], reason: BOT_MESSAGES_CHANGED_REASON }]);
  expect(aborts.flatMap((abort) => abort.ids)).not.toContain(room.invocationId);
  await vi.waitFor(() => expect(state(telegramRun)).toBe('aborted'));
  expect(reasons.get(telegramRun)).toBe(BOT_MESSAGES_CHANGED_REASON);
  expect(state(discordRun)).toBe('running');
  expect(state(room.invocationId)).toBe('running');

  // Intake reads the published value: the next message from another bot is stored.
  otherBot(2, 42);
  expect(storedBotMessages()).toBe(1);

  // The same value again writes nothing and stops nothing.
  const text = await p.configText();
  const noop = await p.call('/telegram/bot-messages', put(body.revision, { process_bot_messages: true }));
  expect(noop.status).toBe(200);
  expect((await readJson(noop)).apply).toEqual({ applied: [], restart_required: [], outside_serve: [] });
  expect(await p.configText()).toBe(text);
  expect(aborts).toHaveLength(1);
});

test('the Discord switch is its own field and stops only the running Discord invocations', async () => {
  const { p, scheduler, aborts, reasons, state } = await panelWithRuns();
  const telegram = seedChat(p.fixture.store, BigInt(CHAT_ID));
  const discordConversation = seedDiscordChannel(p.fixture.store);
  const telegramRun = queueRun(p.fixture.store, telegram.conversationId);
  const discordRun = queueRun(p.fixture.store, discordConversation);
  scheduler.start();
  await vi.waitFor(() => {
    expect(state(telegramRun)).toBe('running');
    expect(state(discordRun)).toBe('running');
  });

  const before = await readJson(await p.call('/discord'));
  expect(before.process_bot_messages).toEqual({ saved: false, active: false });
  const telegramBefore = (JSON.parse(await p.configText()) as { telegram: unknown }).telegram;
  const response = await p.call('/discord/bot-messages', put(before.revision, { process_bot_messages: true }));
  expect(response.status).toBe(200);
  expect(await readJson(response)).toMatchObject({
    process_bot_messages: { saved: true, active: true },
    apply: { applied: ['discord.process_bot_messages'], restart_required: [] },
  });
  expect(await fileDiscord(p)).toMatchObject({ process_bot_messages: true });
  expect((JSON.parse(await p.configText()) as { telegram: unknown }).telegram).toEqual(telegramBefore);
  expect(p.fixture.configStore.current().config.discord.process_bot_messages).toBe(true);
  expect(p.fixture.configStore.current().config.telegram.process_bot_messages).toBe(false);

  expect(aborts).toEqual([{ ids: [discordRun], reason: BOT_MESSAGES_CHANGED_REASON }]);
  await vi.waitFor(() => expect(state(discordRun)).toBe('aborted'));
  expect(reasons.get(discordRun)).toBe(BOT_MESSAGES_CHANGED_REASON);
  expect(state(telegramRun)).toBe('running');
});

test('PUT /<host>/bot-messages rejects malformed bodies and missing or stale revisions without writing', async () => {
  const { p, aborts } = await panelWithRuns();
  const { revision } = await readJson(await p.call('/telegram'));
  const text = await p.configText();
  const rejected = async (path: string, init: RequestInit, status: number, error: string) => {
    const response = await p.call(path, init);
    expect(response.status).toBe(status);
    expect(await readJson(response)).toMatchObject({ error });
  };
  for (const host of ['telegram', 'discord']) {
    const path = `/${host}/bot-messages`;
    await rejected(path, put(revision, {}), 400, 'invalid_body');
    await rejected(path, put(revision, { process_bot_messages: 'true' }), 400, 'invalid_body');
    await rejected(path, put(revision, { process_bot_messages: null }), 400, 'invalid_body');
    await rejected(path, put(revision, { process_bot_messages: true, token: null }), 400, 'invalid_body');
    await rejected(path, put(null, { process_bot_messages: true }), 400, 'revision_required');
    await rejected(path, put('0'.repeat(64), { process_bot_messages: true }), 409, 'config_conflict');
    expect((await p.call(path, { method: 'GET' })).status).toBe(405);
  }
  expect(await p.configText()).toBe(text);
  expect(aborts).toEqual([]);
});

test('a programmatic credential saves the switch through the same route', async () => {
  const { p } = await panelWithRuns();
  const { revision } = await readJson(await p.callWithKey('/discord'));
  const response = await p.callWithKey('/discord/bot-messages', put(revision, { process_bot_messages: true }));
  expect(response.status).toBe(200);
  expect((await readJson(response)).process_bot_messages).toEqual({ saved: true, active: true });
});

test('a missing section reads as the default, and saving the default leaves the file without the section', async () => {
  const { p, aborts } = await panelWithRuns({ discord: null });
  const before = await readJson(await p.call('/discord'));
  expect(before).toMatchObject({
    discord_section_present: false,
    process_bot_messages: { saved: false, active: false },
  });
  const text = await p.configText();
  const noop = await p.call('/discord/bot-messages', put(before.revision, { process_bot_messages: false }));
  expect(noop.status).toBe(200);
  expect((await readJson(noop)).apply).toEqual({ applied: [], restart_required: [], outside_serve: [] });
  expect(await p.configText()).toBe(text);

  const created = await p.call('/discord/bot-messages', put(before.revision, { process_bot_messages: true }));
  expect(created.status).toBe(200);
  expect(await readJson(created)).toMatchObject({
    discord_section_present: true,
    process_bot_messages: { saved: true, active: true },
  });
  expect(await fileDiscord(p)).toMatchObject({ process_bot_messages: true, bucket_window_seconds: 15, chats: [] });
  // No Discord run existed, so the change stopped nothing.
  expect(aborts).toEqual([]);
});
