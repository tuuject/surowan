/**
 * The alarm plugin on Discord, end to end: the model schedules a reminder with
 * the real capability, the real scheduler fires it when it is due, and the
 * delivery pings exactly the person the alarm names. Every assertion lands on a
 * stored row, an audit record or the request the REST client would have sent.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { hostExecutionProfile } from '../../src/platform/host-profile.ts';
import { deliveryBlockReason, deliveryTarget } from '../../src/store/delivery-target.ts';
import { conversations, longTasks, taskReceipts, toolCalls } from '../../src/store/schema/index.ts';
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
import { expectLocked } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

const TEN_MINUTES = 10 * 60_000;

test('an alarm created on Discord fires when due and is delivered with a mention of its target', async () => {
  const chain = await openPluginChain();
  const received = new Date();
  await chain.create(
    discordMessage({ id: MESSAGE_ID(1), content: 'remind me to stretch in ten minutes', timestamp: received }),
  );
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('the message did not open an invocation');
  }
  const scheduledAt = new Date(received.getTime() + TEN_MINUTES).toISOString();

  const created = await chain.run(invocationId, [
    callCapability('alarm', { target_user_id: ALICE_ID, summary: 'stretch', datetime: scheduledAt }),
    sendCall({ text: 'ok, in ten minutes' }),
    finish(),
  ]);
  expect(created).toEqual({ state: 'completed', reason: 'completed' });

  // Stored: the task belongs to the Discord conversation and keeps the Snowflake exactly.
  const [task] = chain.store.orm.select().from(longTasks).where(eq(longTasks.pluginId, 'alarm')).all();
  expect(task).toMatchObject({ state: 'waiting', scheduledAt, createdByUserId: BigInt(ALICE_ID) });
  expect(JSON.parse(task?.payloadJson ?? '{}')).toEqual({
    target_user_id: ALICE_ID,
    target_display_name: 'Alice',
    summary: 'stretch',
  });
  expect(JSON.parse(task?.deliveryJson ?? '{}')).toEqual({
    bypassDailyBudget: true,
    mentionUser: { userId: ALICE_ID, displayName: 'Alice' },
  });
  // Audited: the capability ran through `execute` as a side effect and succeeded.
  expect(
    chain.store.orm
      .select({ name: toolCalls.toolName, state: toolCalls.state, sideEffect: toolCalls.sideEffect })
      .from(toolCalls)
      .where(eq(toolCalls.toolName, 'alarm'))
      .all(),
  ).toEqual([{ name: 'alarm', state: 'success', sideEffect: true }]);
  expect(chain.rest.sent).toHaveLength(1);

  // Nothing fires early; at the scheduled time the scheduler opens an invocation for the task round.
  expect(chain.core.scheduler.processTasksDue(new Date(Date.parse(scheduledAt) - 1_000))).toEqual([]);
  const [alarmInvocation] = chain.core.scheduler.processTasksDue(new Date(Date.parse(scheduledAt) + 1_000));
  if (alarmInvocation === undefined) {
    throw new Error('the due alarm did not open an invocation');
  }
  const fired = await chain.run(alarmInvocation, [sendCall({ text: 'time to stretch' }), finish()]);
  expect(fired).toEqual({ state: 'completed', reason: 'completed' });

  // The delivery names Alice in the text, and pings only her.
  expect(chain.rest.sent).toHaveLength(2);
  expect(chain.rest.sent[1]?.body.content).toBe(`<@${ALICE_ID}> time to stretch`);
  expectLocked(chain.rest.sent[1] as (typeof chain.rest.sent)[number], { users: [ALICE_ID] });
  // The receipt was claimed and handled by that invocation.
  expect(chain.store.orm.select().from(taskReceipts).all()).toEqual([
    expect.objectContaining({ taskId: task?.id, status: 'completed', state: 'claimed', invocationId: alarmInvocation }),
  ]);
  await chain.closeChain();
});

test('an alarm cannot target someone who is not visible in the Discord invocation', async () => {
  const chain = await openPluginChain();
  const received = new Date();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'remind bob', timestamp: received }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('the message did not open an invocation');
  }
  const scheduledAt = new Date(received.getTime() + TEN_MINUTES).toISOString();
  await chain.run(invocationId, [
    callCapability('alarm', { target_user_id: BOB_ID, summary: 'nope', datetime: scheduledAt }),
    finish(),
  ]);
  expect(chain.store.orm.select().from(longTasks).all()).toEqual([]);
  expect(
    chain.store.orm
      .select({ state: toolCalls.state, code: toolCalls.errorCode })
      .from(toolCalls)
      .where(eq(toolCalls.toolName, 'alarm'))
      .all(),
  ).toEqual([{ state: 'error', code: 'alarm_target_not_authorized' }]);
  await chain.closeChain();
});

test('a task round is deliverable to a configured Discord channel and blocked once the channel leaves the configuration', async () => {
  const chain = await openPluginChain();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'hello', timestamp: new Date() }));
  // The only conversation the single message created.
  const [conversation] = chain.store.orm.select({ id: conversations.id }).from(conversations).all();
  if (conversation === undefined) {
    throw new Error('expected a conversation');
  }
  const target = deliveryTarget(chain.store.orm, conversation.id);
  if (target === undefined) {
    throw new Error('expected a delivery target');
  }
  expect(target.hostKind).toBe(hostExecutionProfile('discord').kind);
  const config = chain.configStore.current().config;
  expect(deliveryBlockReason(chain.store.orm, config, target)).toBeUndefined();
  expect(deliveryBlockReason(chain.store.orm, { ...config, discord: { ...config.discord, chats: [] } }, target)).toBe(
    'chat_removed',
  );
  await chain.closeChain();
});
