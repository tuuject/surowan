/**
 * Who is a bot, as the Discord conversation says it. The shared protocol tells
 * the model to answer another bot only when it is addressed and never to carry
 * a bot-to-bot exchange on; on Telegram a bot is told by a username ending in
 * "bot", which on Discord is only a naming habit. Discord's own classification
 * (`author.bot`, or a webhook) is carried into the frozen snapshot and shown as
 * a `bot` token in the header the runtime writes, and the Discord rule points
 * at that token.
 *
 * The chain is the real one: ingestion, the frozen snapshot rows, the context
 * builder and the prompt the model is handed.
 */
import { fauxAssistantMessage, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import { afterEach, expect, test } from 'vitest';
import { invocationMessages } from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  BOB_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  MESSAGE_ID,
  openChain,
  sendCall,
} from './chain-fixtures.ts';

afterEach(closeConnectionFixtures);

interface ModelInput {
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

/** The tokens inside the brackets of the header of message `no`, as the model reads them. */
function headerTokens(injection: string, no: number): readonly string[] {
  const line = injection.split('\n').find((candidate) => candidate.startsWith(`[${no} `));
  if (line === undefined) {
    throw new Error(`the batch has no header for message ${no}`);
  }
  return line.slice(1, line.indexOf(']')).split(' ');
}

const WEBHOOK_ID = '1500000000000000001';

/** Four people speak, then Alice opens the batch; what the model reads and the system prompt it reads it under. */
async function readConversation() {
  const chain = await openChain({
    config: (config) => {
      config.discord.process_bot_messages = true;
    },
  });
  const spoke = new Date();
  // Stored as history (a bot message alone opens no batch), then Alice's message opens it.
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(1),
      content: 'beep',
      timestamp: spoke,
      author: { id: BOB_ID, username: 'otherapp', bot: true },
    }),
  );
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(2),
      content: 'from a webhook',
      timestamp: spoke,
      author: { id: '1500000000000000002', username: 'hooky' },
      webhookId: WEBHOOK_ID,
    }),
  );
  // A person whose username merely ends in "bot".
  await chain.create(
    discordMessage({
      id: MESSAGE_ID(3),
      content: 'I am a human',
      timestamp: spoke,
      author: { id: '1500000000000000003', username: 'robot' },
    }),
  );
  await chain.create(
    discordMessage({ id: MESSAGE_ID(4), content: 'hello everyone', timestamp: spoke, author: { id: ALICE_ID } }),
  );
  const [invocationId] = chain.due(spoke);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  let injection = '';
  let system = '';
  await chain.run(invocationId, [
    (context: ModelInput) => {
      const newest = [...context.messages].reverse().find((message) => message.role === 'user');
      const blocks = (Array.isArray(newest?.content) ? newest.content : []) as { type: string; text?: string }[];
      injection = blocks.find((block) => block.type === 'text')?.text ?? '';
      system = getCurrentSystemPrompt(context.messages as never);
      return sendCall({ text: 'hi' });
    },
    finish(),
  ] as never);
  return { chain, injection, system };
}

test('the header marks what Discord says is a bot, and nothing that only looks like one', async () => {
  const { chain, injection } = await readConversation();

  // An application account and a webhook are bots, whatever they are called.
  expect(headerTokens(injection, 1)).toContain('bot');
  expect(headerTokens(injection, 2)).toContain('bot');
  // A person is not, even with a username that ends in "bot", and the author of the batch is not.
  expect(headerTokens(injection, 3)).not.toContain('bot');
  expect(headerTokens(injection, 4)).not.toContain('bot');
  // The marker sits among the runtime's own tokens, before anything the sender wrote.
  expect(headerTokens(injection, 1).slice(0, 3)).toEqual([expect.any(String), expect.any(String), 'bot']);
  await chain.closeChain();
});

test('the frozen snapshot carries the classification only for a bot, as a runtime-written field', async () => {
  const { chain } = await readConversation();

  const senders = chain.store.orm
    .select({ json: invocationMessages.snapshotJson })
    .from(invocationMessages)
    .orderBy(invocationMessages.sequenceNo)
    .all()
    .map((row) => (JSON.parse(row.json) as { message_id: string; sender: Record<string, unknown> }).sender);

  expect(senders.map((sender) => sender.is_bot)).toEqual([true, true, undefined, undefined]);
  await chain.closeChain();
});

test('the Discord rule names the header marker, not a username', async () => {
  const { chain, system } = await readConversation();

  expect(system).toContain('authored by a Bot (a header marked bot)');
  expect(system).not.toContain('username ending in');
  expect(system).toContain('a header marked bot is a message from a bot account or webhook');
  // The rest of the rule is the shared one.
  expect(system).toContain('MUST send at most one reply and then end the invocation');
  await chain.closeChain();
});

test('without a bot in the conversation the header is the header it always was', async () => {
  const chain = await openChain();
  const received = new Date();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'hello', timestamp: received }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  let injection = '';
  await chain.run(invocationId, [
    (context: ModelInput) => {
      const newest = [...context.messages].reverse().find((message) => message.role === 'user');
      const blocks = (Array.isArray(newest?.content) ? newest.content : []) as { type: string; text?: string }[];
      injection = blocks.find((block) => block.type === 'text')?.text ?? '';
      return fauxAssistantMessage('nothing to say');
    },
  ] as never);

  expect(headerTokens(injection, 1)).toEqual([expect.any(String), expect.any(String), `uid:${ALICE_ID}`, '@alice']);
  const [row] = chain.store.orm.select({ json: invocationMessages.snapshotJson }).from(invocationMessages).all();
  expect(JSON.parse(row?.json ?? '{}').sender).toEqual({ id: ALICE_ID, name: 'Alice', username: 'alice' });
  await chain.closeChain();
});
