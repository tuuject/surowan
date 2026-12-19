import sharp from 'sharp';
import { afterEach, expect, test } from 'vitest';
import { localImageAssets } from '../../src/capabilities/media/local-assets.ts';
import { ingestToolImage } from '../../src/capabilities/media/tool-image-store.ts';
import { createToolImageResolver, readToolImageAsBase64 } from '../../src/capabilities/media/tool-images.ts';
import { encodeContextMessage } from '../../src/context/codec.ts';
import { MemoBlobStore } from '../../src/context/memo-pad/blobs.ts';
import { parseMemoBlobUri } from '../../src/context/memo-pad/index.ts';
import { createSaveMemoImageTool } from '../../src/context/memo-pad/tools/image.ts';
import { ConversationContextStore } from '../../src/context/store/index.ts';
import { toolImageMarker, toolImageRef } from '../../src/platform/tool-images.ts';
import { pathExists } from '../helpers.ts';
import type { MemoFixture } from './fixtures.ts';
import {
  auditRows,
  memoFixture,
  memoToolEnvironment,
  runTool,
  seedChat,
  seedInvocation,
  seedInvocationContext,
} from './fixtures.ts';

const fixtures: MemoFixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.close();
  }
});

async function toolImageFixture() {
  const f = await memoFixture();
  fixtures.push(f);
  const chat = seedChat(f.store, 123_456_789n);
  const invocationId = seedInvocation(f.store, chat.conversationId);
  const context = seedInvocationContext(chat, invocationId);
  const assets = localImageAssets(f.store.orm, f.loaded.config.data_dir);
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 12, g: 34, b: 56 } } })
    .png()
    .toBuffer();
  const stored = await ingestToolImage(assets, chat.chatId, bytes, new AbortController().signal);
  const message = {
    role: 'toolResult' as const,
    toolCallId: 'profile_call',
    toolName: 'read_member_profile',
    content: [{ type: 'text' as const, text: toolImageMarker(stored.assetId) }],
    details: { toolImages: { version: 1, items: [{ ...stored, contentIndex: 0 }] } },
    isError: false,
    timestamp: Date.now(),
  };
  const encoded = encodeContextMessage(message);
  if (encoded === undefined) {
    throw new Error('Tool image result was not encoded');
  }
  const contexts = new ConversationContextStore(f.store);
  const { header } = contexts.open(chat.conversationId, 'memo-tool-image');
  contexts.append(header, {
    invocationId,
    role: encoded.role,
    json: encoded.json,
    estTokens: 10,
    isCheckpoint: false,
  });
  const dataDir = f.loaded.config.data_dir;
  const environment = {
    ...memoToolEnvironment(f, context),
    blobs: new MemoBlobStore({ orm: f.store.orm, root: f.blobRoot }),
    resolveToolImage: (ref: string) => {
      const resolved = createToolImageResolver({
        orm: f.store.orm,
        dataDir,
        conversationId: context.conversationId,
        chatId: context.internalChatId,
      }).resolveRef(ref);
      if (resolved === undefined) {
        return undefined;
      }
      return { read: (signal: AbortSignal) => readToolImageAsBase64(resolved, signal) };
    },
  };
  const save = createSaveMemoImageTool(environment);
  return { f, chat, invocationId, header, stored, environment, save };
}

test('save_memo_image copies a retained tool image into a Chat-owned pwblob', async () => {
  const { f, chat, invocationId, stored, environment, save } = await toolImageFixture();
  const saved = await runTool(save, 'call-save-tool-image', { image_ref: toolImageRef(stored.assetId) });
  const details = saved.details as { blob_uri: string; mime: string; byte_size: number };
  expect(details.blob_uri).toMatch(/^pwblob:\/\/blb_[a-f0-9]{32}$/);
  const blobId = parseMemoBlobUri(details.blob_uri);
  expect(blobId).toBeDefined();
  const blob = environment.blobs.get(blobId!, chat.chatId);
  expect(blob).toBeDefined();
  expect(blob?.mime).toBe(stored.mimeType);
  expect(await pathExists(environment.blobs.absolutePath(blob!))).toBe(true);
  expect(await environment.blobs.content(blob!)).toHaveLength(stored.byteSize);
  expect(details).toEqual({ blob_uri: details.blob_uri, mime: stored.mimeType, byte_size: stored.byteSize });

  await expect(runTool(save, 'call-forged-tool-image', { image_ref: toolImageRef('f'.repeat(32)) })).rejects.toThrow(
    'tool image reference is not visible in this conversation context',
  );
  expect(auditRows(f.store, invocationId)).toEqual([
    { toolCallId: 'call-save-tool-image', toolName: 'save_memo_image', state: 'success', errorCode: null },
    {
      toolCallId: 'call-forged-tool-image',
      toolName: 'save_memo_image',
      state: 'error',
      errorCode: 'image_tool_ref_unauthorized',
    },
  ]);
});
