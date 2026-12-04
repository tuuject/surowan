/**
 * The typing indicator of the Discord host: one round per channel, a round the
 * model asked for that outlives a send, and a host with no connection that does
 * nothing at all.
 */
import { afterEach, expect, test } from 'vitest';
import { createDiscordHost } from '../../src/adapters/local-monolith/discord/host.ts';
import { CHANNEL_ID, closeConnectionFixtures, openChain } from './chain-fixtures.ts';
import { chainWithInvocation, deliveryTarget } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

test('typing is one round per channel, a model-requested round outlives a send, and stopping clears it', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { ref, target } = deliveryTarget(chain);
  expect(target.policy.activity).toMatchObject({ kind: 'typing', refreshMs: 8_000 });
  const pings = async (): Promise<number> => {
    await new Promise((resolve) => setImmediate(resolve));
    return chain.rest.typing.length;
  };
  chain.host.activity.start(target, 'until_delivery');
  chain.host.activity.start(target, 'until_delivery');
  expect(await pings()).toBe(1);
  expect(chain.rest.typing).toEqual([CHANNEL_ID]);
  // The model asks for it: it takes over the runtime's round with a fresh ping.
  chain.host.activity.start(target, 'until_stop');
  expect(await pings()).toBe(2);
  // Publishing ends a runtime-started round, never a model-requested one.
  await chain.host.delivery.deliver({ target, parts: [{ kind: 'text', text: 'hi' }], sendId: 1n, signal: undefined });
  chain.host.activity.start(target, 'until_delivery');
  expect(await pings()).toBe(2);
  chain.host.activity.stop(ref);
  chain.host.activity.start(target, 'until_delivery');
  expect(await pings()).toBe(3);
  await chain.host.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'hi again' }],
    sendId: 2n,
    signal: undefined,
  });
  chain.host.activity.start(target, 'until_delivery');
  expect(await pings()).toBe(4);
  chain.host.activity.stopAll();
  await chain.closeChain();
});

test('a host built over no connection refuses every send without touching a wire', async () => {
  const chain = await openChain();
  const lonely = createDiscordHost({
    store: chain.store,
    transport: () => undefined,
    sendRate: () => ({ sendsPerWindow: 6, windowSeconds: 300 }),
  });
  await chainWithInvocation(chain);
  const { ref } = deliveryTarget(chain);
  const target = { conversation: ref, policy: lonely.policy(ref) };
  const outcome = await lonely.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'hello' }],
    sendId: 1n,
    signal: undefined,
  });
  expect(outcome).toMatchObject({ kind: 'rejected', failure: { reason: 'permanent', code: 'discord_unavailable' } });
  // Typing without a connection is silently nothing.
  lonely.activity.start(target, 'until_delivery');
  expect(chain.rest.typing).toEqual([]);
  await chain.closeChain();
});
