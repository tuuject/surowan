import { and, eq } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { createGroupMemoryReadTools } from '../../src/context/group-memory/tools/index.ts';
import { ConversationContextStore } from '../../src/context/store/index.ts';
import { hostExecutionProfile } from '../../src/platform/host-profile.ts';
import { InvocationContextState } from '../../src/platform/invocation-context.ts';
import * as schema from '../../src/store/schema/index.ts';
import { seedPlaygroundRoom } from '../fixtures/playground-room.ts';
import { invocationCapabilities } from '../helpers.ts';
import { auditRows, runTool, seedInvocation, toolNamed } from '../memo/fixtures.ts';
import {
  groupMemoryFixture,
  groupMemoryReadEnvironment,
  messageIds,
  publishGroupMemoryChatSettings,
  seedMessage,
} from './fixtures.ts';

test('an ignored member is refused and an unknown token is explained, without an internal error', async () => {
  const f = await groupMemoryFixture();
  try {
    seedMessage(f.store, f, {
      telegramMessageId: 300,
      date: new Date('2026-11-18T10:00:00.000Z'),
      text: 'ignored words',
      senderName: 'tcdw',
      senderTelegramId: 12,
    });
    publishGroupMemoryChatSettings(f, { ignored_user_ids: [12] });
    const invocationId = seedInvocation(f.store, f.conversationId);
    const search = toolNamed(
      createGroupMemoryReadTools(groupMemoryReadEnvironment(f, invocationId)),
      'search_member_messages',
    );

    const ignored = await runTool(search, 'call-ignored', { member: 'uid:12' });
    expect(ignored.details).toEqual({ count: 0 });
    expect(ignored.text).toContain('ignore list');
    expect(ignored.text).not.toContain('ignored words');
    expect(ignored.text).not.toContain('<untrusted_member_messages');

    const unknown = await runTool(search, 'call-unknown', { member: 'uid:424242' });
    expect(unknown.details).toEqual({ count: 0 });
    expect(unknown.text).toContain('No member "uid:424242" is part of this Chat');
    expect(unknown.text).toContain('uid:<n>');

    const malformed = await runTool(search, 'call-malformed', { member: 'not-a-token' });
    expect(malformed.details).toEqual({ count: 0 });
    expect(malformed.text).toContain('is not a member token for this Chat');

    expect(auditRows(f.store, invocationId)).toEqual([
      { toolCallId: 'call-ignored', toolName: 'search_member_messages', state: 'success', errorCode: null },
      { toolCallId: 'call-unknown', toolName: 'search_member_messages', state: 'success', errorCode: null },
      { toolCallId: 'call-malformed', toolName: 'search_member_messages', state: 'success', errorCode: null },
    ]);
  } finally {
    await f.close();
  }
});

test('a room member token resolves through the room host', async () => {
  const f = await groupMemoryFixture();
  try {
    const room = seedPlaygroundRoom(f.store, {
      messages: [
        { seq: 11, text: 'first room message', sender: 0 },
        { seq: 12, text: 'second room message', sender: 1 },
        { seq: 13, text: 'third room message', sender: 0 },
      ],
    });
    const profile = hostExecutionProfile('playground');
    expect(profile.memberToken({ senderRowId: 7n, hostSenderId: null, hostSenderType: null })).toBe('member:member_7');
    expect(profile.parseMemberToken('member:member_7')).toEqual({ senderRowId: 7n });
    expect(profile.parseMemberToken('member_7')).toEqual({ senderRowId: 7n });
    expect(profile.parseMemberToken('uid:7')).toBeNull();

    const header = new ConversationContextStore(f.store).open(room.conversationId, 'hash-room').header;
    const context = new InvocationContextState({
      invocationId: room.invocationId,
      conversationId: room.conversationId,
      hostKind: 'playground',
      language: 'zh-CN',
      hostChatId: null,
      internalChatId: room.chatId,
      threadId: 0n,
      completion: null,
    });
    const tools = createGroupMemoryReadTools({
      store: f.store,
      configStore: f.configStore,
      context,
      capabilities: invocationCapabilities(f.store, f.loaded.config, header),
    });
    const search = toolNamed(tools, 'search_member_messages');
    const alice = room.senderIds[0];
    if (alice === undefined) {
      throw new Error('room sender was not seeded');
    }

    const found = await runTool(search, 'call-room', { member: `member:member_${alice}` });
    expect(messageIds(found.text)).toEqual(['13', '11']);
    expect(found.text).toContain(`member:member_${alice}] Alice`);
    expect(found.text).not.toContain('second room message');

    const bob = room.senderIds[1];
    if (bob === undefined) {
      throw new Error('room sender was not seeded');
    }
    const other = await runTool(search, 'call-room-bob', { member: `member_${bob}` });
    expect(messageIds(other.text)).toEqual(['12']);

    const huge = await runTool(search, 'call-room-huge', {
      member: 'member:member_9223372036854775808',
    });
    expect(huge.details).toEqual({ count: 0 });
    expect(huge.text).toContain('is not a member token for this Chat');
  } finally {
    await f.close();
  }
});

test('member tokens outside the store id bounds are rejected as tokens, not internal errors', async () => {
  const f = await groupMemoryFixture();
  try {
    seedMessage(f.store, f, {
      telegramMessageId: 820,
      date: new Date('2026-11-18T10:00:00.000Z'),
      text: 'still here',
      senderName: 'Natu',
      senderTelegramId: 11,
    });
    const invocationId = seedInvocation(f.store, f.conversationId);
    const search = toolNamed(
      createGroupMemoryReadTools(groupMemoryReadEnvironment(f, invocationId)),
      'search_member_messages',
    );

    expect(hostExecutionProfile('telegram').parseMemberToken('uid:9223372036854775808')).toBeNull();
    expect(hostExecutionProfile('playground').parseMemberToken('member:member_9223372036854775808')).toBeNull();
    // The upper bounds themselves are valid ids.
    expect(hostExecutionProfile('telegram').parseMemberToken('uid:9007199254740991')).toEqual({
      hostSenderId: 9007199254740991n,
    });
    expect(hostExecutionProfile('playground').parseMemberToken('member:member_9223372036854775807')).toEqual({
      senderRowId: 9223372036854775807n,
    });

    const hugeTelegram = await runTool(search, 'call-huge-telegram', { member: 'uid:9223372036854775808' });
    expect(hugeTelegram.details).toEqual({ count: 0 });
    expect(hugeTelegram.text).toContain('is not a member token for this Chat');
  } finally {
    await f.close();
  }
});

test('a sender row from another host is not a member of a room', async () => {
  const f = await groupMemoryFixture();
  try {
    seedMessage(f.store, f, {
      telegramMessageId: 840,
      date: new Date('2026-11-18T10:00:00.000Z'),
      text: 'telegram message',
      senderName: 'Natu',
      senderTelegramId: 11,
    });
    const telegramSender = f.store.orm
      .select({ id: schema.senders.id })
      .from(schema.senders)
      .where(and(eq(schema.senders.hostKind, 'telegram'), eq(schema.senders.hostSenderId, 11n)))
      .get();
    if (telegramSender === undefined) {
      throw new Error('telegram sender was not seeded');
    }
    const room = seedPlaygroundRoom(f.store);
    const header = new ConversationContextStore(f.store).open(room.conversationId, 'hash-cross-host').header;
    const context = new InvocationContextState({
      invocationId: room.invocationId,
      conversationId: room.conversationId,
      hostKind: 'playground',
      language: 'zh-CN',
      hostChatId: null,
      internalChatId: room.chatId,
      threadId: 0n,
      completion: null,
    });
    const tools = createGroupMemoryReadTools({
      store: f.store,
      configStore: f.configStore,
      context,
      capabilities: invocationCapabilities(f.store, f.loaded.config, header),
    });
    const search = toolNamed(tools, 'search_member_messages');

    // The row id exists, but it is a Telegram sender: a room token may not name it.
    const found = await runTool(search, 'call-cross-host', {
      member: `member:member_${telegramSender.id}`,
    });
    expect(found.details).toEqual({ count: 0 });
    expect(found.text).toContain('No member');
    expect(found.text).not.toContain('no visible stored messages');
  } finally {
    await f.close();
  }
});

test('a Telegram Chat does not find a Discord sender that happens to share the number', async () => {
  const f = await groupMemoryFixture();
  try {
    seedMessage(f.store, f, {
      telegramMessageId: 300,
      date: new Date('2026-11-18T10:00:00.000Z'),
      text: 'telegram words',
      senderName: 'tcdw',
      senderTelegramId: 12,
    });
    // The same user id on Discord is another person, with a row of their own.
    f.store.orm
      .insert(schema.senders)
      .values({
        hostKind: 'discord',
        hostSenderType: 'user',
        hostSenderId: 55n,
        displayName: 'Discord twin',
        isBot: false,
        updatedAt: '2026-11-18T10:00:00.000Z',
      })
      .run();
    const invocationId = seedInvocation(f.store, f.conversationId);
    const search = toolNamed(
      createGroupMemoryReadTools(groupMemoryReadEnvironment(f, invocationId)),
      'search_member_messages',
    );
    const own = await runTool(search, 'call-own', { member: 'uid:12' });
    expect(own.details).toEqual({ count: 1 });
    const twin = await runTool(search, 'call-twin', { member: 'uid:55' });
    expect(twin.details).toEqual({ count: 0 });
    expect(twin.text).toContain('No member "uid:55" is part of this Chat');
    expect(twin.text).not.toContain('Discord twin');
  } finally {
    await f.close();
  }
});
