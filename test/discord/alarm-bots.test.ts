/**
 * Who an alarm can name on Discord. With `process_bot_messages` on, an
 * application account and a webhook speak in the channel and are shown in the
 * message headers like anyone else, but neither is a person: a webhook has no
 * user to notify (`<@id>` pings nobody) and an application is not someone to
 * remind. They are never a visible sender for the alarm's caller or target, while
 * the header still shows them.
 *
 * The chain is the real one (ingestion, frozen snapshots, the context builder,
 * the alarm capability, the task store); only Discord's wire and the model are fake.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { ContextBuilder } from '../../src/context/builder/index.ts';
import { longTasks, toolCalls } from '../../src/store/schema/index.ts';
import {
  ALICE_ID,
  BOB_ID,
  closeConnectionFixtures,
  discordMessage,
  finish,
  MESSAGE_ID,
  sendCall,
} from './chain-fixtures.ts';
import { callCapability, openPluginChain } from './plugin-fixtures.ts';

afterEach(closeConnectionFixtures);

const WEBHOOK_AUTHOR_ID = '1500000000000000002';
const TEN_MINUTES = 10 * 60_000;

interface ModelInput {
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}

/** An application, a webhook and a person have spoken; Alice's message opens the batch. */
async function conversationWithBots() {
  const chain = await openPluginChain({
    config: (config) => {
      config.discord.process_bot_messages = true;
    },
  });
  const spoke = new Date();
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
      content: 'deploy finished',
      timestamp: spoke,
      author: { id: WEBHOOK_AUTHOR_ID, username: 'hooky' },
      webhookId: '1500000000000000001',
    }),
  );
  await chain.create(discordMessage({ id: MESSAGE_ID(3), content: 'remind me later', timestamp: spoke }));
  const [invocationId] = chain.due(spoke);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  return { chain, invocationId, scheduledAt: new Date(spoke.getTime() + TEN_MINUTES).toISOString() };
}

const alarmRows = (chain: Awaited<ReturnType<typeof openPluginChain>>) =>
  chain.store.orm
    .select({ state: toolCalls.state, code: toolCalls.errorCode })
    .from(toolCalls)
    .where(eq(toolCalls.toolName, 'alarm'))
    .orderBy(toolCalls.id)
    .all();

test('a webhook or an application account is not a target an alarm can name', async () => {
  const { chain, invocationId, scheduledAt } = await conversationWithBots();

  await chain.run(invocationId, [
    callCapability('alarm', { target_user_id: WEBHOOK_AUTHOR_ID, summary: 'ping the hook', datetime: scheduledAt }),
    callCapability('alarm', { target_user_id: BOB_ID, summary: 'ping the app', datetime: scheduledAt }),
    callCapability('alarm', { target_user_id: ALICE_ID, summary: 'ping alice', datetime: scheduledAt }),
    sendCall({ text: 'done' }),
    finish(),
  ]);

  // Only the person is a target, and nothing was scheduled for either bot.
  expect(alarmRows(chain)).toEqual([
    { state: 'error', code: 'alarm_target_not_authorized' },
    { state: 'error', code: 'alarm_target_not_authorized' },
    { state: 'success', code: null },
  ]);
  const tasks = chain.store.orm.select().from(longTasks).where(eq(longTasks.pluginId, 'alarm')).all();
  expect(tasks.map((task) => [task.createdByUserId, JSON.parse(task.payloadJson).target_user_id])).toEqual([
    [BigInt(ALICE_ID), ALICE_ID],
  ]);
  await chain.closeChain();
});

test('the headers still show the bots, and a retained batch is read back without them', async () => {
  const { chain, invocationId } = await conversationWithBots();
  let injection = '';

  await chain.run(invocationId, [
    (context: ModelInput) => {
      const newest = [...context.messages].reverse().find((message) => message.role === 'user');
      const blocks = (Array.isArray(newest?.content) ? newest.content : []) as { type: string; text?: string }[];
      injection = blocks.find((block) => block.type === 'text')?.text ?? '';
      return sendCall({ text: 'seen' });
    },
    finish(),
  ] as never);

  // Bot messages stay in the conversation the model reads.
  expect(injection).toContain(`uid:${BOB_ID}`);
  expect(injection).toContain(`uid:${WEBHOOK_AUTHOR_ID}`);
  expect(injection).toContain('deploy finished');
  // What a restart rebuilds from the headers is the same set of people as what the run had.
  expect(ContextBuilder.collectVisibleSenders(injection).map((sender) => sender.userId)).toEqual([BigInt(ALICE_ID)]);
  await chain.closeChain();
});
