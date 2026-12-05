/**
 * The mentions no Discord request may resolve, and the reply reference. Discord
 * resolves every user, role and `@everyone` token in a body unless the request
 * says otherwise, and both the model's text and the content it quotes are
 * untrusted, so each outbound request carries a lock that never comes from the
 * text. (`FakeDiscordRest` also refuses any request that lacks one, so every
 * other test in this directory enforces the same rule.)
 */
import { afterEach, expect, test } from 'vitest';
import { toSenderId } from '../../src/platform/im-host/identity.ts';
import type { ImOutgoingPart } from '../../src/platform/im-host/delivery.ts';
import { ALICE_ID, closeConnectionFixtures, finish, MESSAGE_ID, openChain, sendCall } from './chain-fixtures.ts';
import type { SentRequest } from './rest-fakes.ts';
import { chainWithInvocation, deliveryTarget, expectLocked } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

test('every outbound request carries the locked mentions, whatever the text or the reply says', async () => {
  const chain = await openChain();
  const invocationId = await chainWithInvocation(chain);
  await chain.run(invocationId, [
    // Text that tries every way of pinging.
    sendCall({ text: '@everyone @here <@&123456789> <@987654321098765432> <@!42>' }),
    sendCall({ text: 'answering you', reply_to_message_id: '1' }),
    finish(),
  ]);
  expect(chain.rest.sent).toHaveLength(2);
  // The body is exactly the model's text: nothing was escaped or dropped, and nothing in it pings.
  expect(chain.rest.sent[0]?.body.content).toBe('@everyone @here <@&123456789> <@987654321098765432> <@!42>');
  expectLocked(chain.rest.sent[0] as SentRequest);
  expect(chain.rest.sent[0]?.body.message_reference).toBeUndefined();
  // A reply pings the one person it answers, and nobody else.
  expectLocked(chain.rest.sent[1] as SentRequest, { replied: true });
  expect(chain.rest.sent[1]?.body.message_reference).toEqual({
    message_id: MESSAGE_ID(1),
    fail_if_not_exists: false,
  });
  await chain.closeChain();
});

test('a completion mention pings exactly the one user it names and shows as a mention prefix', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);
  const part: ImOutgoingPart = {
    kind: 'text',
    text: 'your timer is up',
    mention: { senderId: toSenderId(BigInt(ALICE_ID)), displayName: 'Alice' },
  };
  // The size check sees the prefix Discord will get.
  expect(chain.host.delivery.compose(part, target.policy.delivery)).toEqual({
    text: `<@${ALICE_ID}> your timer is up`,
    markup: null,
  });
  const outcome = await chain.host.delivery.deliver({ target, parts: [part], sendId: 1n, signal: undefined });
  expect(outcome).toMatchObject({ kind: 'delivered', recordedByHost: false });
  const [request] = chain.rest.sent;
  expect(request?.body.content).toBe(`<@${ALICE_ID}> your timer is up`);
  expectLocked(request as SentRequest, { users: [ALICE_ID] });
  await chain.closeChain();
});

test('a reply to a number this Chat never allocated goes out as a plain message instead of failing', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);
  const outcome = await chain.host.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'hello' }],
    sendId: 1n,
    replyToMessageId: 9_999n,
    signal: undefined,
  });
  expect(outcome.kind).toBe('delivered');
  expect(chain.rest.sent[0]?.body.message_reference).toBeUndefined();
  expectLocked(chain.rest.sent[0] as SentRequest);
  await chain.closeChain();
});
