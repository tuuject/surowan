/**
 * A slash command after its acknowledgement.
 *
 * A deferred response fixes its audience when it is created and cannot be
 * changed, so everything that happens after the acknowledgement has to keep the
 * promise made in it: a command that no longer deserves its public audience
 * (refused on a second look, failed) answers its caller privately in a new
 * message and removes the public one; a command that is still running when its
 * connection ends does not start and is waited for; and one slow command never
 * delays the acknowledgement of the next. The fake REST also plays the part of
 * Discord's documented quirk: a follow-up right after a deferral is an edit of
 * it, keeping its audience, so no test passes by sending one too early.
 */
import { DiscordAPIError } from '@discordjs/rest';
import { afterEach, expect, test, vi } from 'vitest';
import { COMMAND_NOT_RUN_REPLY } from '../../src/adapters/local-monolith/discord/interactions.ts';
import { IGNORED_HELP_HINT } from '../../src/orchestration/bot-commands/help.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import { chatPause, chats, discordChatState } from '../../src/store/schema/index.ts';
import { TEST_DISCORD_ADMIN_ID } from '../fixtures/discord-config.ts';
import { closeConnectionFixtures, OTHER_CHANNEL_ID, openChain } from './chain-fixtures.ts';
import { ADMIN, BOB, callbacks, DENIED, edits, slashCommand } from './command-fixtures.ts';
import { assertLockedMentions, EPHEMERAL } from './interaction-fakes.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeConnectionFixtures();
});

const kinds = (chain: Awaited<ReturnType<typeof openChain>>): string[] =>
  chain.rest.interactions.map((call) => call.kind);

/** Publishes a configuration edit, the way a hot reload would between an acknowledgement and its command. */
function publish(chain: Awaited<ReturnType<typeof openChain>>, edit: (config: RawConfig) => void): void {
  const current = chain.configStore.current();
  const next = structuredClone(current.config);
  edit(next);
  chain.configStore.publish({ ...current, config: next });
}

const deferred = () => {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test.each([
  [
    'the channel was removed from the allowlist',
    (config: RawConfig) => {
      config.discord.chats = [];
    },
    '此频道未启用。',
  ],
  [
    'the member lost their admin rights',
    (config: RawConfig) => {
      config.discord.admins = [];
    },
    DENIED,
  ],
  [
    'the member opted out of the bot',
    (config: RawConfig) => {
      config.discord.chats[0]!.ignored_user_ids = [TEST_DISCORD_ADMIN_ID];
    },
    IGNORED_HELP_HINT,
  ],
])(
  'a public command refused on a second look because %s answers privately and does not run',
  async (_label, edit, reply) => {
    const chain = await openChain();
    // The configuration changes while the acknowledgement is on its way.
    chain.rest.onRespond = () => publish(chain, edit);

    await chain.interact(slashCommand({ name: 'pause', user: ADMIN, token: 'tok-late' }));

    // Acknowledged publicly (it passed screening), then dismissed, then a private message: never an edit of the channel's.
    expect(kinds(chain)).toEqual(['respond', 'delete', 'followup']);
    expect(callbacks(chain)[0]?.callback).toEqual({ type: 5 });
    expect(chain.rest.interactions.at(-1)).toMatchObject({
      kind: 'followup',
      token: 'tok-late',
      followup: { flags: EPHEMERAL },
    });
    expect(chain.rest.interactions.at(-1)).toMatchObject({ followup: { content: reply } });
    expect(edits(chain)).toEqual([]);
    expect(chain.rest.followupsFoldedIntoEdits).toBe(0);
    // The command never ran: nothing is paused, and the channel got no Chat row from it.
    expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
    expect(chain.store.orm.select().from(chats).all()).toEqual([]);
  },
);

test('a caller-only command refused on a second look edits its private response in place', async () => {
  const chain = await openChain();
  chain.rest.onRespond = () =>
    publish(chain, (config: RawConfig) => {
      config.discord.chats = [];
    });

  await chain.interact(slashCommand({ name: 'whoami', user: ADMIN }));

  // Its deferral is already private, so there is nothing to dismiss.
  expect(kinds(chain)).toEqual(['respond', 'edit']);
  expect(callbacks(chain)[0]?.callback).toEqual({ type: 5, data: { flags: EPHEMERAL } });
  expect(edits(chain)[0]?.edit.content).toBe('此频道未启用。');
});

test('a refusal the command service itself reports after the edge admitted it is private too', async () => {
  const chain = await openChain();
  vi.spyOn(chain.commands, 'runOutcome').mockResolvedValue({ kind: 'refused', text: DENIED });

  await chain.interact(slashCommand({ name: 'pause', user: ADMIN }));

  expect(kinds(chain)).toEqual(['respond', 'delete', 'followup']);
  expect(chain.rest.interactions.at(-1)).toMatchObject({ followup: { content: DENIED, flags: EPHEMERAL } });
});

test('when the public response cannot be dismissed, no text is sent that could land in the channel', async () => {
  const chain = await openChain();
  vi.spyOn(chain.commands, 'runOutcome').mockResolvedValue({ kind: 'refused', text: DENIED });
  chain.rest.deleteFailures.push(
    new DiscordAPIError({ message: 'Unknown Webhook', code: 10015 }, 10015, 404, 'DELETE', 'x', {}),
  );

  await chain.interact(slashCommand({ name: 'pause', user: ADMIN }));

  // A follow-up now would be taken as an edit of the public response and show the refusal to everyone.
  expect(kinds(chain)).toEqual(['respond', 'delete', 'edit']);
  expect(edits(chain)[0]?.edit.content).toBe(COMMAND_NOT_RUN_REPLY);
  expect(JSON.stringify(chain.rest.interactions)).not.toContain(DENIED);
  expect(chain.rest.followupsFoldedIntoEdits).toBe(0);
});

test('a slow command does not delay the acknowledgement of the next interaction', async () => {
  const chain = await openChain();
  const slow = deferred();
  const original = chain.commands.runOutcome.bind(chain.commands);
  vi.spyOn(chain.commands, 'runOutcome').mockImplementation(async (command, ...rest) => {
    if (command.name === 'model') {
      await slow.promise;
    }
    return await original(command, ...rest);
  });

  await chain.acknowledge(slashCommand({ name: 'model', user: ADMIN, token: 'tok-slow' }));
  // Its answer is still being worked on, and the next interaction is acknowledged all the same.
  await chain.acknowledge(slashCommand({ name: 'whoami', user: ADMIN, token: 'tok-next' }));

  expect(callbacks(chain).map((call) => call.token)).toEqual(['tok-slow', 'tok-next']);
  expect(edits(chain)).toEqual([]);

  slow.release();
  await chain.settled();
  expect(edits(chain).map((call) => call.token)).toEqual(['tok-slow', 'tok-next']);
});

test('commands of one chat run one after another in the order they were acknowledged', async () => {
  const chain = await openChain();
  const slow = deferred();
  const order: string[] = [];
  const original = chain.commands.runOutcome.bind(chain.commands);
  vi.spyOn(chain.commands, 'runOutcome').mockImplementation(async (command, ...rest) => {
    order.push(`start:${command.name}`);
    if (command.name === 'pause') {
      await slow.promise;
    }
    const outcome = await original(command, ...rest);
    order.push(`end:${command.name}`);
    return outcome;
  });

  await chain.acknowledge(slashCommand({ name: 'pause', user: ADMIN }));
  await chain.acknowledge(slashCommand({ name: 'resume', user: ADMIN }));
  await pause(30);
  expect(order).toEqual(['start:pause']);

  slow.release();
  await chain.settled();
  expect(order).toEqual(['start:pause', 'end:pause', 'start:resume', 'end:resume']);
  expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
});

test('a command whose connection ended before it started never starts', async () => {
  const chain = await openChain();
  const slow = deferred();
  const started: string[] = [];
  vi.spyOn(chain.commands, 'runOutcome').mockImplementation(async (command) => {
    started.push(command.name);
    await slow.promise;
    return { kind: 'done', text: 'done' };
  });
  await chain.acknowledge(slashCommand({ name: 'pause', user: ADMIN }));
  // Acknowledged while the first one holds the chat; the token is replaced before it gets its turn.
  await chain.acknowledge(slashCommand({ name: 'resume', user: ADMIN }));

  chain.manager.applyToken({ kind: 'token', token: 'replacement-token' });
  slow.release();
  await chain.manager.whenIdle();
  await pause(50);

  expect(started).toEqual(['pause']);
});

test('a shutdown waits for a command that is still running before the store goes', async () => {
  const chain = await openChain({ stopTimeoutMs: 5_000 });
  const slow = deferred();
  let finished = false;
  vi.spyOn(chain.commands, 'runOutcome').mockImplementation(async () => {
    await slow.promise;
    finished = true;
    return { kind: 'done', text: 'done' };
  });
  await chain.acknowledge(slashCommand({ name: 'pause', user: ADMIN }));

  const shutdown = chain.manager.shutdown();
  await pause(60);
  expect(finished).toBe(false);
  let settled = false;
  void shutdown.then(() => {
    settled = true;
  });
  await pause(30);
  expect(settled).toBe(false);

  slow.release();
  await shutdown;
  expect(finished).toBe(true);
});

test('a command from a thread is refused before the allowlist is asked, even when its id is allowlisted', async () => {
  const chain = await openChain();

  await chain.interact(slashCommand({ name: 'pause', user: ADMIN, channelType: 11 }));

  expect(kinds(chain)).toEqual(['respond']);
  expect(callbacks(chain)[0]?.callback).toEqual({
    type: 4,
    data: { content: '暂不支持在子区或论坛帖子中使用该命令。', flags: EPHEMERAL, allowed_mentions: { parse: [] } },
  });
  expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
  expect(chain.store.orm.select().from(chats).all()).toEqual([]);
});

test('the channel comes from channel.id, and the deprecated channel_id is only a fallback', async () => {
  const chain = await openChain();

  // Discord's newer payloads may carry only the nested channel.
  await chain.interact(slashCommand({ name: 'pause', user: ADMIN, omitChannelId: true }));
  expect(edits(chain).at(-1)?.edit.content).toBe('已暂停本群互动，发送 /resume 可恢复。');
  expect(chain.store.orm.select().from(chatPause).all()).toHaveLength(1);

  // When both are present the nested one decides, whatever the top-level field says.
  const conflicting = slashCommand({ name: 'resume', user: ADMIN });
  (conflicting as unknown as Record<string, unknown>).channel_id = OTHER_CHANNEL_ID;
  await chain.interact(conflicting);
  expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
});

test('a failed or repeated acknowledgement creates no Chat, guild or group-memory row and runs nothing', async () => {
  const chain = await openChain();
  chain.rest.callbackFailures.push(new Error('Discord is down'));
  chain.rest.callbackFailures.push(
    new DiscordAPIError(
      { message: 'Interaction has already been acknowledged.', code: 40060 },
      40060,
      400,
      'POST',
      'x',
      {},
    ),
  );

  await chain.interact(slashCommand({ name: 'cut_topic', user: ADMIN }));
  await chain.interact(slashCommand({ name: 'pause', user: ADMIN }));

  expect(chain.store.orm.select().from(chats).all()).toEqual([]);
  expect(chain.store.orm.select().from(discordChatState).all()).toEqual([]);
  expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
  expect(edits(chain)).toEqual([]);
});

test('a member the payload does not name is told so privately, and an option under another name is not the argument', async () => {
  const chain = await openChain();

  await chain.interact(slashCommand({ name: 'whoami', user: ADMIN, member: null }));
  expect(callbacks(chain)[0]?.callback).toEqual({
    type: 4,
    data: { content: '无法识别发送者。', flags: EPHEMERAL, allowed_mentions: { parse: [] } },
  });

  // `/effort` takes its argument from the option registered as `value`, and from no other.
  await chain.interact(slashCommand({ name: 'effort', user: ADMIN, options: [{ name: 'other', value: 'high' }] }));
  expect(edits(chain).at(-1)?.edit.content).toContain('思考强度');
  expect(edits(chain).at(-1)?.edit.content).not.toContain('已为本群设置');
  // A null entry among the options is ignored rather than thrown over.
  await chain.interact(slashCommand({ name: 'whoami', user: BOB, rawOptions: [null, { name: 'value' }] }));
  expect(edits(chain).at(-1)?.edit.content).toBe(BOB.id);
});

test('the scheduler hears of a command before its answer is written, and also when it failed', async () => {
  const chain = await openChain();
  const gate = deferred();
  chain.rest.editGate = gate.promise;
  const before = chain.wakes.length;

  await chain.acknowledge(slashCommand({ name: 'pause', user: ADMIN }));
  await pause(30);
  // The final edit is stuck on Discord; the command itself is done and the scheduler already knows.
  expect(chain.wakes.length).toBe(before + 1);
  expect(edits(chain)).toEqual([]);
  gate.release();
  await chain.settled();

  vi.spyOn(chain.commands, 'runOutcome').mockRejectedValue(new Error('after a possible write'));
  const afterFirst = chain.wakes.length;
  await chain.interact(slashCommand({ name: 'resume', user: ADMIN }));
  expect(chain.wakes.length).toBe(afterFirst + 1);
});

test('what the command log keeps of a failure is its status and code, never an address, a token or a body', async () => {
  const chain = await openChain();
  const SECRET = 'interaction-secret-token-value';
  chain.rest.editFailures.push(
    new DiscordAPIError(
      { message: `Unknown interaction ${SECRET}`, code: 10062 },
      10062,
      404,
      'PATCH',
      `https://discord.test/api/v10/webhooks/1/${SECRET}/messages/@original`,
      { body: { content: 'the answer' } },
    ),
  );
  chain.secrets.remember(SECRET);

  await chain.interact(slashCommand({ name: 'whoami', user: ADMIN, token: SECRET }));
  vi.spyOn(chain.commands, 'runOutcome').mockRejectedValue(new Error(`boom with ${SECRET} inside`));
  await chain.interact(slashCommand({ name: 'whoami', user: ADMIN, token: 'another-token-value' }));

  const logged = JSON.stringify(chain.events);
  expect(logged).not.toContain(SECRET);
  expect(logged).not.toContain('webhooks/');
  expect(chain.logged('command_reply_failed')).toEqual([
    expect.objectContaining({ stage: 'edit', status: 404, discord_code: 10062 }),
  ]);
  expect(chain.logged('command_failed')).toEqual([expect.objectContaining({ stage: 'run' })]);
});

test('commands register again on a fresh READY of the same instance, not on a resume', async () => {
  const chain = await openChain();
  const afterConnect = chain.rest.registered.length;
  expect(afterConnect).toBeGreaterThanOrEqual(1);

  chain.gateway.emit({ kind: 'resumed' });
  await pause(30);
  expect(chain.rest.registered).toHaveLength(afterConnect);

  // The first registration failed earlier; the SDK re-identifies by itself, and this is its second chance.
  chain.rest.registerFailures.push(new Error('Missing Access'));
  chain.gateway.emit({
    kind: 'ready',
    user: { id: chain.identities[0]?.id ?? '', username: 'bot' },
    applicationId: chain.identities[0]?.applicationId ?? '',
  });
  await pause(30);
  expect(chain.rest.registered).toHaveLength(afterConnect + 1);
  chain.gateway.emit({
    kind: 'ready',
    user: { id: chain.identities[0]?.id ?? '', username: 'bot' },
    applicationId: chain.identities[0]?.applicationId ?? '',
  });
  await pause(30);
  expect(chain.rest.registered).toHaveLength(afterConnect + 2);
  // And what it registered is the whole list each time.
  expect(chain.rest.registered.at(-1)?.commands.length).toBeGreaterThan(0);
});

test('everything a command says carries exactly the command lock: nothing resolved, nobody pinged', async () => {
  // The rule the fake REST applies to every callback, edit and follow-up of every command test.
  expect(() => assertLockedMentions({ parse: [] })).not.toThrow();
  for (const loose of [
    { parse: [], users: ['987654321098765001'] },
    { parse: [], replied_user: true },
    { parse: ['users'] },
    {},
    undefined,
  ]) {
    expect(() => assertLockedMentions(loose), JSON.stringify(loose)).toThrow();
  }

  // And what the bot actually sends: a refusal, an answer and a private notice.
  const chain = await openChain();
  await chain.interact(slashCommand({ name: 'pause', user: BOB }));
  await chain.interact(slashCommand({ name: 'whoami', user: ADMIN }));
  vi.spyOn(chain.commands, 'runOutcome').mockRejectedValue(new Error('boom'));
  await chain.interact(slashCommand({ name: 'pause', user: ADMIN }));
  for (const call of chain.rest.interactions) {
    const mentions =
      call.kind === 'respond' && call.callback.type === 4
        ? call.callback.data.allowed_mentions
        : call.kind === 'edit'
          ? call.edit.allowed_mentions
          : call.kind === 'followup'
            ? call.followup.allowed_mentions
            : undefined;
    if (call.kind !== 'delete' && !(call.kind === 'respond' && call.callback.type === 5)) {
      expect(mentions).toEqual({ parse: [] });
    }
  }
});

test('a direct-message interaction (no guild, a DM channel, a top-level user) is refused as not a server channel', async () => {
  const chain = await openChain();

  await chain.interact(slashCommand({ name: 'pause', user: ADMIN, guildId: null }));

  expect(callbacks(chain)[0]?.callback).toEqual({
    type: 4,
    data: { content: '该命令只能在服务器频道中使用。', flags: EPHEMERAL, allowed_mentions: { parse: [] } },
  });
  expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
});
