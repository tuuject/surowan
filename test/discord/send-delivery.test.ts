/**
 * What the Discord host promises about one delivery: its time, its contract of
 * one part per call, the difference between "refused before anything was sent"
 * and "aborted while it was in flight", and what an answer it cannot read means.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { DiscordPayloadError } from '../../src/adapters/local-monolith/discord/payloads.ts';
import { classifyDiscordDeliveryError } from '../../src/adapters/local-monolith/discord/failures.ts';
import { discordMessageNumbers, hostSends, messages } from '../../src/store/schema/index.ts';
import {
  closeConnectionFixtures,
  discordMessage,
  finish,
  MESSAGE_ID,
  numbersOf,
  openChain,
  sendCall,
} from './chain-fixtures.ts';
import { chainWithInvocation, deliveryTarget, toolAudit } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

/** A time Discord could have reported long ago, with milliseconds that a floor to seconds would lose. */
const ACCEPTED_AT = '2025-01-01T10:00:00.800Z';

test('the host receipt and the outgoing record keep the milliseconds Discord reported', async () => {
  const chain = await openChain();
  chain.rest.timestamp = () => ACCEPTED_AT;
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);

  const outcome = await chain.host.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'hello' }],
    sendId: 1n,
    signal: undefined,
  });

  expect(outcome).toMatchObject({
    kind: 'delivered',
    messages: [{ partIndex: 0, sentAtMilliseconds: Date.parse(ACCEPTED_AT) }],
  });
  await chain.closeChain();
});

test('a reply in the same second as its parent is stored after it', async () => {
  const chain = await openChain();
  chain.rest.timestamp = () => ACCEPTED_AT;
  const parentAt = new Date('2025-01-01T10:00:00.100Z');
  const received = new Date();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'say something', timestamp: parentAt }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }

  await chain.run(invocationId, [sendCall({ text: 'answer', reply_to_message_id: '1' }), finish()]);

  const stored = chain.store.orm
    .select({ sentAt: messages.sentAt, sentByBot: messages.sentByBot, messageNo: messages.messageNo })
    .from(messages)
    .orderBy(messages.messageNo)
    .all();
  expect(stored.map((row) => row.sentAt)).toEqual([parentAt.toISOString(), ACCEPTED_AT]);
  expect(stored[0]?.sentAt && stored[1]?.sentAt && stored[0].sentAt < stored[1].sentAt).toBe(true);
  expect(stored[1]?.sentByBot).toBe(true);
  await chain.closeChain();
});

test('an abort that lands before the request is issued is a known refusal; one in flight is unknown', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);
  const early = new AbortController();
  early.abort();

  const before = await chain.host.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'too late' }],
    sendId: 1n,
    signal: early.signal,
  });

  expect(before).toMatchObject({ kind: 'rejected', failure: { reason: 'aborted', outcomeUnknown: false } });
  expect(chain.rest.sent).toEqual([]);

  // The request is on its way when the abort lands: Discord may already have it.
  const late = new AbortController();
  chain.rest.onCreate = () => late.abort();
  chain.rest.failures.push(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
  const inFlight = await chain.host.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'maybe sent' }],
    sendId: 2n,
    signal: late.signal,
  });

  expect(chain.rest.sent).toHaveLength(1);
  expect(inFlight).toMatchObject({ kind: 'rejected', failure: { reason: 'aborted', outcomeUnknown: true } });
  await chain.closeChain();
});

test('a delivery takes exactly one part and refuses anything else before a request is made', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);

  const many = await chain.host.delivery.deliver({
    target,
    parts: [
      { kind: 'text', text: 'one' },
      { kind: 'text', text: 'two' },
    ],
    sendId: 1n,
    replyToMessageId: 1n,
    signal: undefined,
  });
  const none = await chain.host.delivery.deliver({ target, parts: [], sendId: 2n, signal: undefined });

  expect(many).toMatchObject({
    kind: 'rejected',
    failure: { reason: 'permanent', code: 'multipart_unsupported', outcomeUnknown: false },
  });
  expect(none).toMatchObject({ kind: 'rejected', failure: { reason: 'permanent', code: 'no_parts' } });
  expect(chain.rest.sent).toEqual([]);
  expect(numbersOf(chain)).toHaveLength(1);
  await chain.closeChain();
});

test('the typing indicator stops at the first acceptance, even when the message cannot be numbered', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);
  chain.host.activity.start(target, 'until_delivery');
  await new Promise((resolve) => setImmediate(resolve));
  expect(chain.rest.typing).toHaveLength(1);
  // Discord accepts the message but the process cannot record its number.
  chain.rest.nextId = 'not-a-snowflake';

  const outcome = await chain.host.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'accepted' }],
    sendId: 1n,
    signal: undefined,
  });

  expect(outcome).toMatchObject({ kind: 'rejected', failure: { outcomeUnknown: true, code: 'discord_record_failed' } });
  // The round is over: a new runtime-started round pings again instead of joining a live one.
  chain.host.activity.start(target, 'until_delivery');
  await new Promise((resolve) => setImmediate(resolve));
  expect(chain.rest.typing).toHaveLength(2);
  chain.host.activity.stopAll();
  await chain.closeChain();
});

test('an answer to a message POST that cannot be read is an unknown outcome and takes no number', async () => {
  const chain = await openChain();
  const invocationId = await chainWithInvocation(chain);
  const failure = new DiscordPayloadError('a message');
  expect(classifyDiscordDeliveryError(failure)).toMatchObject({
    reason: 'transient',
    code: 'discord_response_unreadable',
    outcomeUnknown: true,
  });
  chain.rest.failures.push(failure);

  await chain.run(invocationId, [sendCall({ text: 'sent, but who knows' }), finish()]);

  expect(toolAudit(chain)).toEqual([
    expect.objectContaining({ state: 'outcome_unknown', code: 'discord_response_unreadable' }),
  ]);
  expect(
    chain.store.orm
      .select({ state: hostSends.state })
      .from(hostSends)
      .where(eq(hostSends.state, 'outcome_unknown'))
      .all(),
  ).toHaveLength(1);
  // Only the inbound message holds a number.
  expect(chain.store.orm.select().from(discordMessageNumbers).all()).toHaveLength(1);
  await chain.closeChain();
});
