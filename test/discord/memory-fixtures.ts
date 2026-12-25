/**
 * Stored Discord conversation plus one real invocation, for the tests that run
 * the recall tools and the Memo Pad against a Discord Chat. The messages travel
 * through the real ingestion edge, so the numbers they carry are the ones the
 * edge allocated.
 */
import { and, eq } from 'drizzle-orm';
import type { GroupMemoryReadEnvironment } from '../../src/context/group-memory/tools/shared.ts';
import { InvocationContextState, unavailableCapabilities } from '../../src/platform/invocation-context.ts';
import { chats, conversations } from '../../src/store/schema/index.ts';
import { seedInvocation } from '../memo/fixtures.ts';
import {
  ALICE_ID,
  BOB_ID,
  CHANNEL_ID,
  discordMessage,
  MESSAGE_ID,
  type MessageOptions,
  openChain,
} from './chain-fixtures.ts';
import type { Chain } from './chain-types.ts';
import type { FixtureOptions } from './connection-fixtures.ts';

/** The people who talk in the fixture channel, by the id and name they carry on Discord. */
export const PEOPLE = {
  alice: { id: ALICE_ID, username: 'alice', globalName: 'Alice' },
  bob: { id: BOB_ID, username: 'bob', globalName: 'Bob' },
} as const;

export interface Spoken {
  readonly who: keyof typeof PEOPLE;
  readonly text: string;
  readonly at: Date;
}

export interface MemoryChain {
  readonly chain: Chain;
  readonly chatId: bigint;
  readonly conversationId: bigint;
  /** A finished invocation of the Chat's conversation: the audit parent every tool call needs, without opening a batch. */
  invocation(): bigint;
  /** The context an invocation of this Chat has. */
  context(invocationId: bigint): InvocationContextState;
  /** What the group-memory read tools receive for `invocationId`. */
  readEnvironment(invocationId: bigint): GroupMemoryReadEnvironment;
}

/** Ingests `script` in order through the Gateway and returns the chain with its stored Chat. */
export async function openMemoryChain(
  script: readonly Spoken[],
  options: FixtureOptions = {},
  /** Runs before the script is ingested: rows another host or thread leaves in the store first. */
  before?: (chain: Chain) => void,
): Promise<MemoryChain> {
  const chain = await openChain(options);
  before?.(chain);
  for (const [index, spoken] of script.entries()) {
    const person = PEOPLE[spoken.who];
    const message: MessageOptions = {
      id: MESSAGE_ID(index + 1),
      content: spoken.text,
      author: person,
      timestamp: spoken.at,
    };
    await chain.create(discordMessage(message));
  }
  // A native chat id is unique within its host only, and a chat may hold several conversations: the
  // chat is the Discord one, the conversation is the channel's own (a Discord channel has no threads).
  const [chat] = chain.store.orm
    .select()
    .from(chats)
    .where(and(eq(chats.hostKind, 'discord'), eq(chats.hostChatId, BigInt(CHANNEL_ID))))
    .all();
  const [conversation] =
    chat === undefined
      ? []
      : chain.store.orm
          .select()
          .from(conversations)
          .where(and(eq(conversations.chatId, chat.id), eq(conversations.messageThreadId, 0n)))
          .all();
  if (chat === undefined || conversation === undefined) {
    throw new Error('the script stored no conversation');
  }
  const context = (invocationId: bigint): InvocationContextState =>
    new InvocationContextState({
      invocationId,
      conversationId: conversation.id,
      hostKind: 'discord',
      language: 'zh-CN',
      hostChatId: BigInt(CHANNEL_ID),
      internalChatId: chat.id,
      threadId: 0n,
      completion: null,
    });
  return {
    chain,
    chatId: chat.id,
    conversationId: conversation.id,
    invocation: () => seedInvocation(chain.store, conversation.id),
    context,
    readEnvironment: (invocationId) => ({
      store: chain.store,
      configStore: chain.configStore,
      context: context(invocationId),
      capabilities: unavailableCapabilities(),
    }),
  };
}
