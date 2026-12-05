/**
 * A send in flight while its Discord instance stops.
 *
 * A rate-limited send waits and then asks the host again. The host reads the
 * REST client of the connection of the moment, so the instant a stop begins that
 * client must be gone: closing the Gateway can take a while, and a retry that
 * wakes up inside that window must not publish through a token that is being
 * removed or replaced.
 */
import { afterEach, expect, test } from 'vitest';
import { closeConnectionFixtures, finish, openChain, sendCall } from './chain-fixtures.ts';
import { restRateLimited, waitUntil } from './connection-fixtures.ts';
import { chainWithInvocation, toolAudit } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A connection whose Gateway takes as long as the test wants to close. */
function slowToClose() {
  let release: () => void = () => undefined;
  const closing = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    connect: [
      async (gateway: import('./connection-fixtures.ts').FakeGateway) => {
        gateway.ready();
        gateway.destroy = async () => {
          gateway.destroyCount += 1;
          gateway.listener = undefined;
          await closing;
        };
      },
    ],
  };
}

test.each([
  ['the token is removed', { kind: 'disabled' as const }],
  ['the token is replaced', { kind: 'token' as const, token: 'replacement-token' }],
])(
  'a send waiting out a 429 never resumes against the old client when %s and the Gateway closes slowly',
  async (_label, source) => {
    const gateway = slowToClose();
    const chain = await openChain({ connect: gateway.connect, stopTimeoutMs: 10_000, abortGraceMs: 20 });
    const invocationId = await chainWithInvocation(chain);
    chain.rest.failures.push(restRateLimited(1_000));
    const running = chain.run(invocationId, [sendCall({ text: 'late reply' }), finish()]);
    await waitUntil(() => chain.rest.sent.length === 1);

    chain.manager.applyToken(source);
    await waitUntil(() => chain.links[0]?.gateway.destroyCount === 1);
    // The Gateway is still closing when the rate-limit wait ends and the send asks again.
    await pause(1_400);

    expect(chain.rest.sent).toHaveLength(1);
    expect(chain.holder.current).toBeUndefined();
    await running;
    expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'discord_unavailable' })]);
    gateway.release();
    await chain.manager.whenIdle();
    await chain.closeChain();
  },
);
