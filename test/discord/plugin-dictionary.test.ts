/**
 * The dictionary plugin on Discord, through the whole chain: the model writes a
 * group entry for the channel it is in, and a batch that uses the term gets the
 * entry injected into its context.
 */
import { fauxAssistantMessage, type FauxResponseFactory } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { DictionaryStore } from '../../src/plugins/dictionary/store.ts';
import { dictionaryEntries, toolCalls } from '../../src/store/schema/index.ts';
import { CHANNEL_ID, closeConnectionFixtures, discordMessage, finish, MESSAGE_ID } from './chain-fixtures.ts';
import { callCapability, openPluginChain } from './plugin-fixtures.ts';

afterEach(closeConnectionFixtures);

test('an entry the model adds on Discord is stored for that channel, under its host', async () => {
  const chain = await openPluginChain();
  const received = new Date();
  await chain.create(
    discordMessage({ id: MESSAGE_ID(1), content: '"wuwu" means crying, remember it', timestamp: received }),
  );
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('the message did not open an invocation');
  }
  await chain.run(invocationId, [
    callCapability('add_dictionary_entry', {
      term: 'wuwu',
      definition: 'crying, written as a sound',
      aliases: ['呜呜'],
    }),
    finish(),
  ]);

  // Stored for this channel's identity: the host and the Snowflake, exactly.
  expect(chain.store.orm.select().from(dictionaryEntries).all()).toEqual([
    expect.objectContaining({
      scope: 'group',
      hostKind: 'discord',
      chatId: BigInt(CHANNEL_ID),
      term: 'wuwu',
      enabled: true,
      revision: 1n,
    }),
  ]);
  expect(
    chain.store.orm
      .select({ state: toolCalls.state, sideEffect: toolCalls.sideEffect })
      .from(toolCalls)
      .where(eq(toolCalls.toolName, 'add_dictionary_entry'))
      .all(),
  ).toEqual([{ state: 'success', sideEffect: true }]);
  await chain.closeChain();
});

test('a batch that uses a term of the channel dictionary carries the entry in its context', async () => {
  const chain = await openPluginChain();
  const entry = new DictionaryStore(chain.store.orm).create({
    term: 'wuwu',
    definition: 'crying, written as a sound',
    aliases: [],
    scope: 'group',
    hostKind: 'discord',
    chatId: BigInt(CHANNEL_ID),
    enabled: true,
  });
  // A same-numbered chat of another host has its own word, which this channel must never see.
  new DictionaryStore(chain.store.orm).create({
    term: 'wuwu',
    definition: 'someone else entirely',
    aliases: [],
    scope: 'group',
    hostKind: 'telegram',
    chatId: BigInt(CHANNEL_ID),
    enabled: true,
  });
  const received = new Date();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'wuwu, that test was hard', timestamp: received }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('the message did not open an invocation');
  }
  const requests: string[] = [];
  const capture: FauxResponseFactory = (context) => {
    requests.push(JSON.stringify(context.messages));
    return fauxAssistantMessage('done');
  };
  await chain.run(invocationId, [capture]);
  const request = requests[0] ?? '';
  expect(request).toContain('<untrusted_dictionary>');
  expect(request).toContain(`[${entry.id} r1] wuwu (this group)`);
  expect(request).toContain('crying, written as a sound');
  expect(request).not.toContain('someone else entirely');
  await chain.closeChain();
});
