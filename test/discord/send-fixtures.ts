/**
 * Shared steps of the Discord send tests: a chain with one message waiting to be
 * answered, the delivery target of its conversation, the audit rows a send
 * leaves, and the one rule every outbound request must obey.
 */
import { eq, sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { identityConversation } from '../../src/platform/im-host/identity.ts';
import type { ImDeliveryTarget } from '../../src/platform/im-host/policy.ts';
import { chats, conversations, invocations, toolCalls } from '../../src/store/schema/index.ts';
import { discordMessage, MESSAGE_ID } from './chain-fixtures.ts';
import type { Chain } from './chain-types.ts';
import type { SentRequest } from './rest-fakes.ts';

/** The rule every outbound request obeys, wherever it came from: nothing resolves from the text. */
export function expectLocked(
  request: SentRequest,
  options: { users?: readonly string[]; replied?: boolean } = {},
): void {
  const mentions = request.body.allowed_mentions as unknown as Record<string, unknown>;
  expect(mentions.parse).toEqual([]);
  expect(mentions).not.toHaveProperty('roles');
  expect(mentions).not.toHaveProperty('everyone');
  expect(Object.keys(mentions).sort()).toEqual(
    [
      'parse',
      ...(options.users === undefined ? [] : ['users']),
      ...(options.replied === true ? ['replied_user'] : []),
    ].sort(),
  );
  if (options.users !== undefined) {
    expect(mentions.users).toEqual(options.users);
  }
  // A reply pings the author of the message it answers, and it carries the reference that says which.
  if (options.replied === true) {
    expect(mentions.replied_user).toBe(true);
    expect(request.body.message_reference).toBeDefined();
  } else {
    expect(request.body.message_reference).toBeUndefined();
  }
}

/** Receives one message and turns its bucket into an invocation. */
export async function chainWithInvocation(chain: Chain): Promise<bigint> {
  const received = new Date();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'say something', timestamp: received }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('expected an invocation');
  }
  return invocationId;
}

/**
 * Ends an invocation the way the scheduler does once its run returned, so the
 * conversation is free for the next batch. `chain.run` drives the runtime alone,
 * and a run left `running` would have the next message attach to it instead.
 */
export function settleInvocation(chain: Chain, invocationId: bigint): void {
  const finishedAt = new Date().toISOString();
  chain.store.orm
    .update(invocations)
    .set({ state: 'completed', completionReason: 'completed', finishedAt })
    .where(eq(invocations.id, invocationId))
    .run();
  chain.store.orm.run(
    sql`UPDATE buckets SET state = 'completed', finished_at = ${finishedAt}, updated_at = ${finishedAt}
         WHERE state = 'running'
           AND id IN (SELECT bucket_id FROM invocation_buckets WHERE invocation_id = ${invocationId})`,
  );
}

/** The `send` rows of the audit trail, in order. */
export const toolAudit = (chain: Chain) =>
  chain.store.orm
    .select({
      name: toolCalls.toolName,
      state: toolCalls.state,
      code: toolCalls.errorCode,
      result: toolCalls.resultText,
    })
    .from(toolCalls)
    .where(eq(toolCalls.toolName, 'send'))
    .orderBy(toolCalls.id)
    .all();

/** The conversation the stored message belongs to, as a delivery target. */
export function deliveryTarget(chain: Chain): {
  readonly ref: ImDeliveryTarget['conversation'];
  readonly target: ImDeliveryTarget;
} {
  const [chat] = chain.store.orm.select().from(chats).all();
  const [conversation] = chain.store.orm.select().from(conversations).all();
  if (chat === undefined || conversation === undefined) {
    throw new Error('expected a stored conversation');
  }
  const ref = identityConversation(
    { hostChatId: chat.hostChatId, internalChatId: chat.id, threadId: 0n, conversationId: conversation.id },
    'discord',
    'group',
  );
  return { ref, target: { conversation: ref, policy: chain.host.policy(ref) } };
}
