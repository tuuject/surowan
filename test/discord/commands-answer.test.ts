/**
 * How a Discord slash command is answered: acknowledged with the catalog's
 * visibility, run through `BotCommandService`, and answered by editing the
 * response. A replayed or failing command never leaves the interaction hanging.
 */
import { DiscordAPIError } from '@discordjs/rest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { BOT_COMMAND_CATALOG } from '../../src/orchestration/bot-commands/catalog.ts';
import { chatPause, chats, conversationContextCutoffs } from '../../src/store/schema/index.ts';
import { TEST_DISCORD_ADMIN_ID } from '../fixtures/discord-config.ts';
import { CHANNEL_ID, closeConnectionFixtures, discordMessage, MESSAGE_ID, openChain } from './chain-fixtures.ts';
import { ADMIN, BOB, callbacks, edits, lastEdit, slashCommand } from './command-fixtures.ts';
import { APPLICATION_ID } from './connection-fixtures.ts';
import { EPHEMERAL } from './interaction-fakes.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeConnectionFixtures();
});

describe('how a command is answered', () => {
  test('a state-changing command acts, answers publicly through a deferred callback and edits the result in', async () => {
    const chain = await openChain();
    await chain.interact(slashCommand({ name: 'pause', user: ADMIN, token: 'tok-pause' }));

    // Public: the deferred callback carries no ephemeral flag. The edit reaches the interaction's own token.
    expect(chain.rest.interactions).toEqual([
      { kind: 'respond', interactionId: expect.any(String), token: 'tok-pause', callback: { type: 5 } },
      {
        kind: 'edit',
        applicationId: APPLICATION_ID,
        token: 'tok-pause',
        edit: { content: '已暂停本群互动，发送 /resume 可恢复。', allowed_mentions: { parse: [] } },
      },
    ]);
    const [chat] = chain.store.orm.select().from(chats).all();
    expect(chat).toMatchObject({ hostKind: 'discord', hostChatId: BigInt(CHANNEL_ID) });
    expect(chain.store.orm.select().from(chatPause).all()).toEqual([expect.objectContaining({ chatId: chat?.id })]);

    await chain.interact(slashCommand({ name: 'resume', user: ADMIN }));
    expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
    expect(lastEdit(chain)).toBe('已恢复本群互动。');
  });

  test('a caller-only command is deferred with the ephemeral flag', async () => {
    const chain = await openChain();
    await chain.interact(slashCommand({ name: 'whoami', user: ADMIN }));
    expect(callbacks(chain)).toEqual([expect.objectContaining({ callback: { type: 5, data: { flags: EPHEMERAL } } })]);
    // The Snowflake comes back exactly, above 2^53 and as the string Discord uses.
    expect(lastEdit(chain)).toBe(TEST_DISCORD_ADMIN_ID);
  });

  test('every command is public or caller-only as the catalog says', async () => {
    const chain = await openChain();
    const discordCommands = BOT_COMMAND_CATALOG.filter((entry) => entry.hosts.includes('discord'));
    // The plan's table, spelled out so a catalog edit cannot move a command by accident.
    expect(Object.fromEntries(discordCommands.map((entry) => [entry.name, entry.visibility]))).toEqual({
      help: 'caller',
      pause: 'public',
      resume: 'public',
      status: 'caller',
      model: 'public',
      effort: 'public',
      cut_topic: 'public',
      rebuild_context: 'public',
      whoami: 'caller',
      ignoreme: 'caller',
      unignoreme: 'caller',
      ignorethem: 'public',
      unignorethem: 'public',
    });
    for (const entry of discordCommands) {
      const user = entry.tier === 'admin' ? ADMIN : BOB;
      const before = chain.rest.interactions.length;
      await chain.interact(slashCommand({ name: entry.name, user }));
      const made = chain.rest.interactions.slice(before);
      expect(
        made.map((call) => call.kind),
        entry.name,
      ).toEqual(['respond', 'edit']);
      expect(made[0], entry.name).toMatchObject({
        callback: entry.visibility === 'caller' ? { type: 5, data: { flags: EPHEMERAL } } : { type: 5 },
      });
      expect((made[0] as { callback: { data?: unknown } }).callback.data !== undefined, entry.name).toBe(
        entry.visibility === 'caller',
      );
    }
  });

  test('a reply longer than a Discord message is cut to what Discord accepts', async () => {
    const chain = await openChain();
    vi.spyOn(chain.commands, 'runOutcome').mockResolvedValue({ kind: 'done', text: 'x'.repeat(2_500) });
    await chain.interact(slashCommand({ name: 'status', user: ADMIN }));
    expect(lastEdit(chain)).toHaveLength(2_000);
    expect(lastEdit(chain).endsWith('…')).toBe(true);
  });

  test('a command that throws is answered privately with a failure notice and the interaction is not left hanging', async () => {
    const chain = await openChain();
    vi.spyOn(chain.commands, 'runOutcome').mockRejectedValue(new Error('boom'));
    await chain.interact(slashCommand({ name: 'pause', user: ADMIN, token: 'tok-throws' }));
    expect(callbacks(chain)).toHaveLength(1);
    // The public deferral is dismissed and the notice goes to the caller alone, never into the channel.
    expect(chain.rest.interactions.map((call) => call.kind)).toEqual(['respond', 'delete', 'followup']);
    expect(chain.rest.interactions.at(-1)).toMatchObject({
      kind: 'followup',
      followup: { content: '命令执行失败，请稍后再试。', flags: EPHEMERAL, allowed_mentions: { parse: [] } },
    });
    expect(edits(chain)).toEqual([]);
    expect(chain.rest.followupsFoldedIntoEdits).toBe(0);
  });

  test('a command that cannot even be screened is still answered, privately', async () => {
    const chain = await openChain();
    vi.spyOn(chain.commands, 'refusal').mockImplementation(() => {
      throw new Error('store unavailable');
    });
    await chain.interact(slashCommand({ name: 'pause', user: ADMIN }));
    expect(callbacks(chain)).toEqual([
      expect.objectContaining({
        callback: {
          type: 4,
          data: { content: '命令执行失败，请稍后再试。', flags: EPHEMERAL, allowed_mentions: { parse: [] } },
        },
      }),
    ]);
    expect(edits(chain)).toEqual([]);
    expect(chain.store.orm.select().from(chatPause).all()).toEqual([]);
  });

  test('a replayed interaction is answered once: the second acknowledgement is refused and the command does not run again', async () => {
    const chain = await openChain();
    const interaction = slashCommand({ name: 'cut_topic', user: ADMIN });
    await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'one' }));
    await chain.interact(interaction);
    expect(chain.store.orm.select().from(conversationContextCutoffs).all()).toEqual([
      expect.objectContaining({ messageNo: 1n }),
    ]);
    await chain.create(discordMessage({ id: MESSAGE_ID(2), content: 'two' }));
    // Discord says the interaction already has its answer: the Gateway resent it.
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
    const editsBefore = edits(chain).length;
    await chain.interact(interaction);
    // Nothing ran a second time: the cutoff did not move to the new message, and no second edit went out.
    expect(chain.store.orm.select().from(conversationContextCutoffs).all()).toEqual([
      expect.objectContaining({ messageNo: 1n }),
    ]);
    expect(edits(chain)).toHaveLength(editsBefore);
  });
});
