/**
 * What each way a Discord send can fail becomes: the contract's failure class,
 * the stable audit code, the state of the host-send and tool-call rows, and
 * whether the failed message took a number. The classification is also pinned
 * against the real REST client in `sdk-adapter.test.ts`.
 */
import { DiscordAPIError, HTTPError, type RateLimitError } from '@discordjs/rest';
import { afterEach, expect, test } from 'vitest';
import {
  abortedDiscordDelivery,
  classifyDiscordDeliveryError,
  DiscordUnavailableError,
} from '../../src/adapters/local-monolith/discord/failures.ts';
import type { ImOutgoingPart } from '../../src/platform/im-host/delivery.ts';
import { discordMessageNumbers, hostSends } from '../../src/store/schema/index.ts';
import { restRateLimited, restUnreachable } from './connection-fixtures.ts';
import { closeConnectionFixtures, finish, openChain, sendCall } from './chain-fixtures.ts';
import { chainWithInvocation, deliveryTarget, toolAudit } from './send-fixtures.ts';

afterEach(closeConnectionFixtures);

const apiError = (status: number, message: string, code: number) =>
  new DiscordAPIError({ message, code }, code, status, 'POST', 'https://discord.test/api/v10/channels/1/messages', {});

test('REST failures become the contract’s failure classes with stable audit codes', () => {
  const rateLimited = restRateLimited(2_500) as RateLimitError;
  expect(classifyDiscordDeliveryError(rateLimited)).toMatchObject({
    reason: 'rate_limited',
    code: 'discord_429',
    outcomeUnknown: false,
    retryAfterSeconds: 3,
  });
  expect(classifyDiscordDeliveryError(apiError(502, 'Bad Gateway', 0))).toMatchObject({
    reason: 'transient',
    code: 'discord_502',
    outcomeUnknown: true,
  });
  expect(
    classifyDiscordDeliveryError(new HTTPError(503, 'Service Unavailable', 'POST', 'https://discord.test/x', {})),
  ).toMatchObject({ reason: 'transient', code: 'discord_503', outcomeUnknown: true });
  const forbidden = classifyDiscordDeliveryError(apiError(403, 'Missing Permissions', 50013));
  expect(forbidden).toMatchObject({ reason: 'permanent', code: 'discord_403', outcomeUnknown: false });
  expect(forbidden.description).toContain('Missing Permissions');
  expect(classifyDiscordDeliveryError(apiError(400, 'Cannot send an empty message', 50006))).toMatchObject({
    reason: 'permanent',
    code: 'discord_400',
  });
  expect(classifyDiscordDeliveryError(restUnreachable())).toMatchObject({
    reason: 'network',
    code: 'discord_network',
    outcomeUnknown: true,
  });
  expect(classifyDiscordDeliveryError(Object.assign(new Error('x'), { name: 'AbortError' }))).toEqual(
    abortedDiscordDelivery(),
  );
  expect(classifyDiscordDeliveryError(new DiscordUnavailableError())).toMatchObject({
    reason: 'permanent',
    code: 'discord_unavailable',
    outcomeUnknown: false,
  });
});

test('a 429 is retried after the wait Discord asked for, and the retry is the audited success', async () => {
  const chain = await openChain();
  const invocationId = await chainWithInvocation(chain);
  chain.rest.failures.push(restRateLimited(10));
  await chain.run(invocationId, [sendCall({ text: 'eventually' }), finish()]);
  expect(chain.rest.sent.map((request) => request.body.content)).toEqual(['eventually', 'eventually']);
  expect(chain.store.orm.select().from(hostSends).all()).toEqual([
    expect.objectContaining({ state: 'success', messageNo: 2n, errorCode: null }),
  ]);
  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'success' })]);
  // Only the accepted message was numbered.
  expect(chain.store.orm.select().from(discordMessageNumbers).all()).toHaveLength(2);
  await chain.closeChain();
});

test('a 5xx leaves the outcome unknown, a 4xx is a refusal, and neither is numbered', async () => {
  const chain = await openChain();
  const invocationId = await chainWithInvocation(chain);
  chain.rest.failures.push(
    new HTTPError(502, 'Bad Gateway', 'POST', 'https://discord.test/api/v10/channels/1/messages', {}),
    apiError(403, 'Missing Permissions', 50013),
    restUnreachable(),
  );
  await chain.run(invocationId, [
    sendCall({ text: 'first try' }),
    sendCall({ text: 'second try' }),
    sendCall({ text: 'third try' }),
    finish(),
  ]);
  expect(toolAudit(chain)).toEqual([
    expect.objectContaining({ state: 'outcome_unknown', code: 'discord_502' }),
    expect.objectContaining({ state: 'error', code: 'discord_403' }),
    expect.objectContaining({ state: 'outcome_unknown', code: 'discord_network' }),
  ]);
  expect(toolAudit(chain)[0]?.result).toContain('Discord send outcome is unknown');
  expect(toolAudit(chain)[1]?.result).toContain('Discord send failed: discord_403 (Missing Permissions');
  expect(chain.store.orm.select({ state: hostSends.state, code: hostSends.errorCode }).from(hostSends).all()).toEqual([
    { state: 'outcome_unknown', code: 'discord_502' },
    { state: 'error', code: 'discord_403' },
    { state: 'outcome_unknown', code: 'discord_network' },
  ]);
  // Only Alice's message holds a number: nothing that failed took one.
  expect(chain.store.orm.select().from(discordMessageNumbers).all()).toHaveLength(1);
  await chain.closeChain();
});

test('with no live connection a send is refused as discord_unavailable and nothing is claimed as sent', async () => {
  const chain = await openChain();
  const invocationId = await chainWithInvocation(chain);
  chain.holder.set(undefined);
  await chain.run(invocationId, [sendCall({ text: 'into the void' }), finish()]);
  expect(chain.rest.sent).toEqual([]);
  expect(toolAudit(chain)).toEqual([expect.objectContaining({ state: 'error', code: 'discord_unavailable' })]);
  await chain.closeChain();
});

test('an aborted delivery reports the abort and sends nothing', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);
  const controller = new AbortController();
  controller.abort();
  const outcome = await chain.host.delivery.deliver({
    target,
    parts: [{ kind: 'text', text: 'too late' }],
    sendId: 1n,
    signal: controller.signal,
  });
  // Nothing was on the wire when the abort landed, so the refusal is a known one.
  expect(outcome).toEqual({ kind: 'rejected', failure: abortedDiscordDelivery(false) });
  expect(chain.rest.sent).toEqual([]);
  await chain.closeChain();
});

test('pictures, files and stickers are refused as unsupported until their phase', async () => {
  const chain = await openChain();
  await chainWithInvocation(chain);
  const { target } = deliveryTarget(chain);
  for (const part of [
    { kind: 'photo', bytes: new Uint8Array([1]), fileName: 'a.png' },
    { kind: 'document', files: [{ bytes: new Uint8Array([1]), fileName: 'a.png' }] },
    { kind: 'sticker', stickerRef: 'x' },
  ] as ImOutgoingPart[]) {
    const outcome = await chain.host.delivery.deliver({ target, parts: [part], sendId: 1n, signal: undefined });
    expect(outcome).toMatchObject({ kind: 'rejected', failure: { reason: 'unsupported', outcomeUnknown: false } });
  }
  expect(chain.rest.sent).toEqual([]);
  await chain.closeChain();
});
