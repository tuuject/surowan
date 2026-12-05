/**
 * Hand-written Discord rows for the admin tests, which need stored history but
 * not a live connection: a Chat, its conversation, and numbered messages in the
 * exact shape the ingestion edge leaves them.
 */
import { eq } from 'drizzle-orm';
import type { Orm } from '../../src/store/store.ts';
import { chats, conversations, messageRevisions, messages, senders } from '../../src/store/schema/index.ts';

export interface SeededDiscordChat {
  readonly chatId: bigint;
  readonly conversationId: bigint;
}

export function seedDiscordChat(orm: Orm, channelId: bigint, title: string | null = 'general'): SeededDiscordChat {
  const at = new Date().toISOString();
  const chat = orm
    .insert(chats)
    .values({
      hostKind: 'discord',
      hostChatId: channelId,
      canonicalChatId: channelId,
      type: 'group',
      title,
      updatedAt: at,
    })
    .returning({ id: chats.id })
    .get();
  const conversation = orm
    .insert(conversations)
    .values({ chatId: chat.id, messageThreadId: 0n, createdAt: at, updatedAt: at })
    .returning({ id: conversations.id })
    .get();
  return { chatId: chat.id, conversationId: conversation.id };
}

/** One stored Discord message with a first revision; the sender is created on first use. */
export function seedDiscordMessage(
  orm: Orm,
  chat: SeededDiscordChat,
  input: {
    readonly messageNo: bigint;
    readonly userId: bigint;
    readonly name: string;
    readonly text: string;
    readonly at: Date;
  },
): bigint {
  const existing = orm.select({ id: senders.id }).from(senders).where(eq(senders.hostSenderId, input.userId)).get();
  const senderId =
    existing?.id ??
    orm
      .insert(senders)
      .values({
        hostKind: 'discord',
        hostSenderType: 'user',
        hostSenderId: input.userId,
        displayName: input.name,
        username: input.name.toLowerCase(),
        isBot: false,
        updatedAt: input.at.toISOString(),
      })
      .returning({ id: senders.id })
      .get().id;
  const message = orm
    .insert(messages)
    .values({
      hostKind: 'discord',
      conversationId: chat.conversationId,
      chatId: chat.chatId,
      messageNo: input.messageNo,
      visible: true,
      sentByBot: false,
      sentAt: input.at.toISOString(),
      receivedAt: input.at.toISOString(),
    })
    .returning({ id: messages.id })
    .get();
  const revision = orm
    .insert(messageRevisions)
    .values({
      messageId: message.id,
      revisionNo: 1n,
      senderId,
      kind: 'text',
      text: input.text,
      createdAt: input.at.toISOString(),
      rawFragmentJson: '{}',
    })
    .returning({ id: messageRevisions.id })
    .get();
  orm.update(messages).set({ currentRevisionId: revision.id }).where(eq(messages.id, message.id)).run();
  return message.id;
}
