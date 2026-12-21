/**
 * Discord slash-command replies, `/help`, refusals and failure notices follow
 * the channel's `language`; the globally registered command descriptions stay
 * in the default language.
 */
import { afterEach, expect, test, vi } from 'vitest';
import { commandMessages } from '../../src/orchestration/bot-commands/messages/index.ts';
import { TEST_DISCORD_ADMIN_ID } from '../fixtures/discord-config.ts';
import { ALICE_ID, closeConnectionFixtures, openChain } from './chain-fixtures.ts';
import { ADMIN, BOB, callbacks, lastEdit, slashCommand } from './command-fixtures.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeConnectionFixtures();
});

test('replies, help and refusals use the channel language', async () => {
  const chain = await openChain({
    config: (config) => {
      const channel = config.discord.chats[0];
      if (channel === undefined) {
        throw new Error('the fixture has a channel');
      }
      channel.language = 'de';
    },
  });
  const messages = commandMessages('de');

  await chain.interact(slashCommand({ name: 'help', user: ADMIN }));
  expect(lastEdit(chain)).toContain(`/help — ${messages.describe.help}`);
  expect(lastEdit(chain)).toContain(messages.helpAdminHeading);

  await chain.interact(slashCommand({ name: 'pause', user: BOB }));
  expect(callbacks(chain).at(-1)?.callback).toMatchObject({
    type: 4,
    data: { content: messages.denied },
  });

  await chain.interact(slashCommand({ name: 'pause', user: ADMIN }));
  expect(lastEdit(chain)).toBe(messages.paused);
  await chain.interact(slashCommand({ name: 'resume', user: ADMIN }));
  expect(lastEdit(chain)).toBe(messages.resumed);
});

test('ignored hints and failure notices follow the channel language', async () => {
  const chain = await openChain({
    config: (config) => {
      const channel = config.discord.chats[0];
      if (channel === undefined) {
        throw new Error('the fixture has a channel');
      }
      channel.language = 'fr';
      channel.ignored_user_ids = [ALICE_ID, TEST_DISCORD_ADMIN_ID];
    },
  });
  const messages = commandMessages('fr');

  await chain.interact(slashCommand({ name: 'pause', user: ADMIN }));
  expect(callbacks(chain).at(-1)?.callback).toMatchObject({
    type: 4,
    data: { content: messages.ignoredHelpHint },
  });

  await chain.interact(slashCommand({ name: 'help', user: { id: ALICE_ID } }));
  expect(lastEdit(chain)).toContain(messages.ignoredHelpHint);

  const failure = await openChain({
    config: (config) => {
      const channel = config.discord.chats[0];
      if (channel !== undefined) {
        channel.language = 'ja';
      }
    },
  });
  const ja = commandMessages('ja');
  vi.spyOn(failure.commands, 'runOutcome').mockRejectedValue(new Error('boom'));
  await failure.interact(slashCommand({ name: 'status', user: ADMIN }));
  expect(lastEdit(failure)).toBe(ja.commandFailed);
});
