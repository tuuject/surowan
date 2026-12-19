import { expect, test } from 'vitest';
import { createGroupMemoryReadTools } from '../../src/context/group-memory/tools/index.ts';
import { ContextRefStore } from '../../src/context/refs.ts';
import { ConversationContextStore } from '../../src/context/store/index.ts';
import type { GenerationInputImage } from '../../src/platform/image-input.ts';
import { createImageGenerateTool } from '../../src/plugins/image/image.ts';
import type { ImagePluginBridge } from '../../src/plugins/plugin.ts';
import { invocationCapabilities } from '../helpers.ts';
import { fakeScope } from '../image/agent-fixtures.ts';
import { auditRows, runTool, seedInvocation, toolNamed } from '../memo/fixtures.ts';
import { groupMemoryFixture, groupMemoryReadEnvironment, seedMessage, seedMessageMedia } from './fixtures.ts';

/**
 * A2: recall turns a picture that is still inside the reference window into an
 * `img_` ref the current Conversation Context resolves. The incident's shape is
 * the important one: the picture was sent 31 hours ago and its Context message
 * was never part of this run, so no injected ref exists yet.
 */

const HOUR = 3_600_000;

function recordingBridge(submitted: GenerationInputImage[][]): ImagePluginBridge {
  return {
    enabled: () => true,
    enabledFor: () => true,
    submit: async (params) => {
      submitted.push([...params.inputImages]);
      return { generationId: 'gen_recall', replayed: false, modelId: 'model', outputCount: 1 };
    },
    modelList: () => [],
    agentAssets: () => ({ items: [], total: 0, limit: 4, offset: 0 }),
    agentAsset: () => null,
    agentPromptAssets: () => ({ items: [], total: 0, limit: 4, offset: 0 }),
    isAgentPromptVisible: () => false,
  };
}

function refsIn(text: string): string[] {
  return [...text.matchAll(/img_[a-f0-9]{32}/g)].map((match) => match[0]);
}

function mediaRows(f: Awaited<ReturnType<typeof groupMemoryFixture>>, contextId: bigint) {
  return f.store.db
    .prepare<[bigint], { ref: string; kind: string; media_id: bigint | null; source_seq: bigint; expires_at: string }>(
      'SELECT ref, kind, media_id, source_seq, expires_at FROM context_refs WHERE context_id = ? ORDER BY ref',
    )
    .all(contextId);
}

test('a 31-hour-old picture recalled without its Context message resolves into image_generate', async () => {
  const f = await groupMemoryFixture();
  try {
    const now = Date.now();
    const recent = seedMessage(f.store, f, {
      telegramMessageId: 100,
      date: new Date(now - 31 * HOUR),
      text: 'the reference picture',
      senderName: 'Natu',
      senderTelegramId: 11,
    });
    const recentMedia = seedMessageMedia(f.store, recent);
    const expired = seedMessage(f.store, f, {
      telegramMessageId: 101,
      date: new Date(now - 80 * HOUR),
      text: 'an old picture',
      senderName: 'Natu',
      senderTelegramId: 11,
    });
    const expiredMedia = seedMessageMedia(f.store, expired);
    const botPicture = seedMessage(f.store, f, {
      telegramMessageId: 102,
      date: new Date(now - 2 * HOUR),
      text: 'the finished picture',
      kind: 'photo',
      sentByBot: true,
      senderName: 'Surowan',
      senderTelegramId: 999,
    });
    const botMedia = seedMessageMedia(f.store, botPicture);
    const otherTopic = seedMessage(f.store, f, {
      telegramMessageId: 103,
      date: new Date(now - 3 * HOUR),
      text: 'another topic picture',
      threadId: 7n,
      senderName: 'Natu',
      senderTelegramId: 11,
    });
    const otherTopicMedia = seedMessageMedia(f.store, otherTopic);

    const contexts = new ConversationContextStore(f.store);
    const { header } = contexts.open(f.conversationId, 'hash-recall');
    const capabilities = invocationCapabilities(f.store, f.loaded.config, header);
    const invocationId = seedInvocation(f.store, f.conversationId);
    const tools = createGroupMemoryReadTools(groupMemoryReadEnvironment(f, invocationId, capabilities));

    const range = await runTool(toolNamed(tools, 'read_group_messages'), 'call-recall', {
      first_message_id: 100,
      last_message_id: 103,
    });

    const refs = refsIn(range.text);
    expect(refs).toHaveLength(3);
    const recentLine = range.text.split('\n').find((line) => line.startsWith('[100 '));
    const expiredLine = range.text.split('\n').find((line) => line.startsWith('[101 '));
    const botLine = range.text.split('\n').find((line) => line.startsWith('[102 '));
    const topicLine = range.text.split('\n').find((line) => line.startsWith('[103 '));
    expect(recentLine).toMatch(/\[photo img_[a-f0-9]{32}\]/);
    // Outside the reference window: still a marker, never a ref.
    expect(expiredLine).toContain('[photo]');
    expect(expiredLine).not.toContain('img_');
    // The bot's own delivered picture is a media row of this Chat and counts.
    expect(botLine).toMatch(/\[photo img_[a-f0-9]{32}\]/);
    // A picture in another Topic of the same Chat is still this Chat's media.
    expect(topicLine).toContain('topic:7');
    expect(topicLine).toMatch(/\[photo img_[a-f0-9]{32}\]/);
    expect(range.details).toMatchObject({ count: 4, refs: { image_ref: refs } });

    const stored = mediaRows(f, header.id);
    expect(stored).toHaveLength(3);
    expect(stored.map((row) => row.media_id).sort()).toEqual([recentMedia, botMedia, otherTopicMedia].sort());
    expect(stored.map((row) => row.kind)).toEqual(['media', 'media', 'media']);
    expect(stored.map((row) => row.source_seq)).toEqual([1n, 1n, 1n]);
    const expiry = Date.parse(stored[0]?.expires_at ?? '');
    expect(expiry - now).toBeGreaterThan(71 * HOUR);
    expect(expiry - now).toBeLessThan(73 * HOUR);
    expect(stored.map((row) => row.media_id)).not.toContain(expiredMedia);

    // The real reference resolution path, not a mocked lookup: the ref the tool
    // returned is what image_generate accepts.
    const submitted: GenerationInputImage[][] = [];
    const recentRef = refs[0];
    if (recentRef === undefined) {
      throw new Error('recall returned no image ref');
    }
    const imageTool = createImageGenerateTool(fakeScope(recordingBridge(submitted), capabilities.resolveMedia));
    await imageTool.execute?.(
      'call-generate',
      { prompt: 'revise the reference picture', input_image_refs: [recentRef] },
      new AbortController().signal,
    );
    expect(submitted).toEqual([[{ kind: 'media', mediaId: recentMedia }]]);

    expect(auditRows(f.store, invocationId)).toEqual([
      { toolCallId: 'call-recall', toolName: 'read_group_messages', state: 'success', errorCode: null },
    ]);
  } finally {
    await f.close();
  }
});

test('recall authorizes at most 20 pictures per call and says how many it left out', async () => {
  const f = await groupMemoryFixture();
  try {
    const now = Date.now();
    for (let index = 0; index < 25; index += 1) {
      const messageId = seedMessage(f.store, f, {
        telegramMessageId: 300 + index,
        date: new Date(now - 1 * HOUR),
        text: `picture ${index}`,
        senderName: 'Natu',
        senderTelegramId: 11,
      });
      seedMessageMedia(f.store, messageId);
    }
    const contexts = new ConversationContextStore(f.store);
    const { header } = contexts.open(f.conversationId, 'hash-cap');
    const invocationId = seedInvocation(f.store, f.conversationId);
    const tools = createGroupMemoryReadTools(
      groupMemoryReadEnvironment(f, invocationId, invocationCapabilities(f.store, f.loaded.config, header)),
    );

    const range = await runTool(toolNamed(tools, 'read_group_messages'), 'call-cap', {
      first_message_id: 300,
      last_message_id: 324,
    });

    expect(refsIn(range.text)).toHaveLength(20);
    expect(range.text).toContain('5 more pictures');
    expect(range.text).toContain('at most 20 img_ refs are issued per call');
    expect(mediaRows(f, header.id)).toHaveLength(20);
    expect(range.details).toMatchObject({ count: 25 });
  } finally {
    await f.close();
  }
});

test('a range that names another Chat yields no messages and no refs', async () => {
  const f = await groupMemoryFixture({ extraChatIds: [987_654_321] });
  try {
    const other = f.extraChats[0];
    if (other === undefined) {
      throw new Error('extra chat was not seeded');
    }
    const foreignMessage = seedMessage(
      f.store,
      { chatId: other.chatId, conversationId: other.conversationId },
      {
        telegramMessageId: 9001,
        date: new Date(Date.now() - 1 * HOUR),
        text: 'another chat secret',
        senderName: 'Mallory',
        senderTelegramId: 13,
      },
    );
    const foreignMedia = seedMessageMedia(f.store, foreignMessage);

    const contexts = new ConversationContextStore(f.store);
    const { header } = contexts.open(f.conversationId, 'hash-foreign');
    const invocationId = seedInvocation(f.store, f.conversationId);
    const tools = createGroupMemoryReadTools(
      groupMemoryReadEnvironment(f, invocationId, invocationCapabilities(f.store, f.loaded.config, header)),
    );

    const range = await runTool(toolNamed(tools, 'read_group_messages'), 'call-foreign', {
      first_message_id: 9001,
      last_message_id: 9001,
    });
    expect(range.text).toContain('No messages in this range.');
    expect(range.text).not.toContain('img_');
    expect(range.text).not.toContain('another chat secret');
    expect(mediaRows(f, header.id)).toEqual([]);

    // Even the row's own id cannot be authorized through this Context.
    const capabilities = invocationCapabilities(f.store, f.loaded.config, header);
    expect(capabilities.resolveMedia(`img_${'0'.repeat(32)}`)).toBeUndefined();
    expect(foreignMedia).toBeGreaterThan(0n);
    expect(auditRows(f.store, invocationId)).toEqual([
      { toolCallId: 'call-foreign', toolName: 'read_group_messages', state: 'success', errorCode: null },
    ]);
  } finally {
    await f.close();
  }
});

test('recall renews a token an older batch minted instead of returning a dying ref', async () => {
  const f = await groupMemoryFixture();
  try {
    const messageId = seedMessage(f.store, f, {
      telegramMessageId: 600,
      date: new Date(Date.now() - 1 * HOUR),
      text: 'the same reference picture',
      senderName: 'Natu',
      senderTelegramId: 11,
    });
    const mediaId = seedMessageMedia(f.store, messageId);
    const contexts = new ConversationContextStore(f.store);
    const { header } = contexts.open(f.conversationId, 'hash-renew');
    for (let index = 0; index < 5; index += 1) {
      contexts.append(header, {
        invocationId: null,
        isCheckpoint: index % 2 === 0,
        estTokens: 10,
        json: JSON.stringify({ role: 'user', content: `message ${index}`, timestamp: index }),
        role: 'user',
      });
    }
    const refs = new ContextRefStore(f.store, { ttlHours: () => f.loaded.config.agent!.context!.ref_ttl_hours });
    // An earlier injection minted this token on seq 4; it still resolves now,
    // but the next collection at seq 5 would revoke it while the recall result
    // is still in the transcript.
    const oldRef = refs.mediaRef(header, mediaId, 4n);
    contexts.advanceHead(header, 4n);
    expect(refs.resolve(header, oldRef, 'media')?.mediaId).toBe(mediaId);

    const invocationId = seedInvocation(f.store, f.conversationId);
    const tools = createGroupMemoryReadTools(
      groupMemoryReadEnvironment(f, invocationId, invocationCapabilities(f.store, f.loaded.config, header)),
    );
    const range = await runTool(toolNamed(tools, 'read_group_messages'), 'call-renew', {
      first_message_id: 600,
      last_message_id: 600,
    });
    expect(range.text).toContain(oldRef);
    const stored = mediaRows(f, header.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.ref).toBe(oldRef);
    expect(stored[0]?.source_seq).toBe(5n);

    contexts.advanceHead(header, 5n);
    expect(refs.resolve(header, oldRef, 'media')?.mediaId).toBe(mediaId);
  } finally {
    await f.close();
  }
});
