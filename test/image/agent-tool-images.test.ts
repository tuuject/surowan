import type { ToolResultMessage } from '@earendil-works/pi-ai';
import { createImageConfigSnapshot, imageSchema } from '@surowan/image-service';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { createExecuteTool } from '../../src/capabilities/execute-tool.ts';
import { localImageAssets } from '../../src/capabilities/media/local-assets.ts';
import { ingestToolImage } from '../../src/capabilities/media/tool-image-store.ts';
import { createToolImageResolver, readToolImageAsBase64 } from '../../src/capabilities/media/tool-images.ts';
import { encodeContextMessage } from '../../src/context/codec.ts';
import { ConversationContextStore } from '../../src/context/store/index.ts';
import { createImageBridge } from '../../src/image/bridge/index.ts';
import { AgentToolImageUnavailableError } from '../../src/image/bridge/submission.ts';
import { toolImageMarker, toolImageRef } from '../../src/platform/tool-images.ts';
import imagePlugin from '../../src/plugins/image/index.ts';
import { toolCalls } from '../../src/store/schema/index.ts';
import { createToolAudit } from '../../src/store/tool-audit.ts';
import { fakeScope, fixture, type ImageAgentFixture, installImageAgentHooks } from './agent-fixtures.ts';

installImageAgentHooks();

const imageDb = (f: ImageAgentFixture) => drizzle(f.store.db, { schema: imageSchema });

async function pngBytes(seed = 1): Promise<Buffer> {
  return sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: (seed * 37) % 256, g: (seed * 73) % 256, b: (seed * 113) % 256 },
    },
  })
    .png()
    .toBuffer();
}

function allowInputs(f: ImageAgentFixture, maxInputImages: number): void {
  const current = f.service.core.config.current();
  const model = current.models[0];
  if (model === undefined) {
    throw new Error('Missing image model fixture');
  }
  f.service.publishConfig(
    createImageConfigSnapshot({
      version: `max-inputs-${maxInputImages}`,
      models: [{ ...model, capabilities: { ...model.capabilities, maxInputImages } }],
      credentials: { openrouter: 'sk-image-v1' },
    }),
  );
}

function scopeFor(
  f: ImageAgentFixture,
  resolveMedia: (ref: string) => bigint | undefined = () => undefined,
  invocationId = 7n,
) {
  const audit = createToolAudit(f.store, invocationId);
  const base = fakeScope(f.pluginBridge, resolveMedia);
  const scope = {
    ...base,
    orm: f.store.orm,
    config: f.loaded.config,
    audit,
    context: { ...base.context, invocationId },
  };
  const execute = createExecuteTool({
    audit,
    capabilities: imagePlugin.capabilities?.(scope) ?? [],
  });
  return { execute, audit };
}

async function seedToolImage(
  f: ImageAgentFixture,
  options: {
    readonly chatId?: bigint;
    readonly conversationId?: bigint;
    readonly invocationId?: bigint | null;
    readonly details?: boolean;
    readonly seed?: number;
    readonly toolCallId?: string;
  } = {},
) {
  const chatId = options.chatId ?? 100n;
  const conversationId = options.conversationId ?? 42n;
  const assets = localImageAssets(f.store.orm, f.loaded.config.data_dir);
  const stored = await ingestToolImage(assets, chatId, await pngBytes(options.seed ?? 1), new AbortController().signal);
  const reference = { ...stored, contentIndex: 0 };
  const message: ToolResultMessage = {
    role: 'toolResult',
    toolCallId: options.toolCallId ?? `profile_${stored.assetId}`,
    toolName: 'read_member_profile',
    content: [{ type: 'text', text: toolImageMarker(stored.assetId) }],
    ...(options.details === false ? {} : { details: { toolImages: { version: 1, items: [reference] } } }),
    isError: false,
    timestamp: Date.now(),
  };
  const encoded = encodeContextMessage(message);
  if (encoded === undefined) {
    throw new Error('Tool image result was not encoded');
  }
  const contexts = new ConversationContextStore(f.store);
  const { header } = contexts.open(conversationId, 'tool-image-history');
  contexts.append(header, {
    invocationId: options.invocationId ?? 7n,
    role: encoded.role,
    json: encoded.json,
    estTokens: 10,
    isCheckpoint: false,
  });
  return { assetId: stored.assetId, reference, header };
}

async function promoteAsset(f: ImageAgentFixture, name: string): Promise<string> {
  const created = await f.service.core.images.create({
    name,
    base64: (
      await sharp({ create: { width: 4, height: 4, channels: 3, background: '#123456' } })
        .png()
        .toBuffer()
    ).toString('base64'),
    mime: 'image/png',
    description: '',
    category: '',
    source: 'upload',
  });
  f.service.core.images.update(created.id, { agentVisible: true });
  return created.id;
}

test('a retained tool image becomes a core input asset for image_generate', async () => {
  const f = await fixture();
  const { assetId } = await seedToolImage(f);
  const { execute } = scopeFor(f);

  const result = await execute.execute('generate-with-tool-image', {
    action: 'call',
    tool: 'image_generate',
    input: { prompt: 'draw this avatar wearing a santa hat', input_image_refs: [toolImageRef(assetId)] },
  });
  expect(result.content.find((block) => block.type === 'text')?.text).toContain('submitted');

  const generation = imageDb(f).select().from(imageSchema.generations).get();
  expect(generation).toBeDefined();
  const coreId = generation?.snapshot.authored.inputImages[0];
  expect(coreId).toEqual(expect.any(String));
  expect(coreId).not.toBe(assetId);
  expect(generation?.snapshot.imageAssets.map((asset) => asset.id)).toEqual([coreId]);
  expect(generation?.snapshot.imageAssets[0]).toMatchObject({
    name: `输入图 tool-${assetId}`,
    source: 'upload',
    mime: expect.stringMatching(/^image\/(png|jpeg)$/),
  });
  expect(f.service.core.images.get(coreId ?? '')).toMatchObject({ id: coreId, source: 'upload' });
  expect(
    f.store.orm
      .select({ toolName: toolCalls.toolName, state: toolCalls.state, errorCode: toolCalls.errorCode })
      .from(toolCalls)
      .all()
      .find((row) => row.toolName === 'image_generate' && row.state === 'success'),
  ).toEqual({ toolName: 'image_generate', state: 'success', errorCode: null });
});

test('forged, unminted, foreign-conversation and foreign-chat tool refs are rejected with a distinct code', async () => {
  const f = await fixture();
  const { assetId } = await seedToolImage(f);
  // Another conversation in the same Chat minted its own tool image.
  const otherConversation = await seedToolImage(f, { conversationId: 99n, chatId: 100n, seed: 2 });
  // A different Chat has its own canonical history and asset.
  const now = new Date().toISOString();
  f.store.db
    .prepare(
      'INSERT INTO chats (id, host_kind, host_chat_id, canonical_chat_id, type, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(200, 'telegram', 200, 200, 'private', now);
  f.store.db
    .prepare(
      'INSERT INTO conversations (id, chat_id, message_thread_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(300, 200, 0, now, now);
  const foreignChat = await seedToolImage(f, { conversationId: 300n, chatId: 200n, seed: 3 });
  // Same Chat, but this asset was merely staged, never authorized by a tool result.
  const staged = await ingestToolImage(
    localImageAssets(f.store.orm, f.loaded.config.data_dir),
    100n,
    await pngBytes(4),
    new AbortController().signal,
  );
  // A tool result whose text *looks* like a marker but carries no details reference.
  const textOnly = await seedToolImage(f, { details: false, seed: 5 });

  const cases = [
    toolImageRef('a'.repeat(32)),
    toolImageRef(staged.assetId),
    toolImageRef(otherConversation.assetId),
    toolImageRef(foreignChat.assetId),
    toolImageRef(textOnly.assetId),
    toolImageRef(assetId.toUpperCase()),
  ];
  const rejectedIds: string[] = [];
  for (const [index, ref] of cases.entries()) {
    const { execute } = scopeFor(f);
    await expect(
      execute.execute(`reject-tool-image-${index}`, {
        action: 'call',
        tool: 'image_generate',
        input: { prompt: 'p', input_image_refs: [ref] },
      }),
    ).rejects.toThrow(/tool image reference .* is not authorized/);
    const rows = f.store.orm
      .select({ state: toolCalls.state, errorCode: toolCalls.errorCode })
      .from(toolCalls)
      .all()
      .filter((row) => row.errorCode !== null && row.state === 'error');
    rejectedIds.push(rows.at(-1)?.errorCode ?? '');
  }
  expect(new Set(rejectedIds)).toEqual(new Set(['image_tool_ref_unauthorized']));
  expect(imageDb(f).select().from(imageSchema.generations).all()).toEqual([]);
  expect(f.service.core.images.list({ q: '', limit: 100, offset: 0 }).total).toBe(0);
  expect(f.tasks.scoped('image', 42n).list()).toEqual([]);
  expect(f.calls).toEqual([]);
});

test('tool, img_ and library refs keep their order and count toward MAX_INPUT_REFS', async () => {
  const f = await fixture();
  allowInputs(f, 16);
  const { assetId } = await seedToolImage(f);
  const libraryId = await promoteAsset(f, '库图');
  const { execute } = scopeFor(f, (ref) => (ref === 'img_five' ? 5n : ref === 'img_six' ? 6n : undefined));
  await execute.execute('mixed-refs', {
    action: 'call',
    tool: 'image_generate',
    input: {
      prompt: 'mix them',
      input_image_refs: ['img_five', toolImageRef(assetId), 'img_six'],
      library_image_refs: [libraryId],
    },
  });
  const generation = imageDb(f).select().from(imageSchema.generations).get();
  expect(generation?.snapshot.imageAssets.map((asset) => asset.name)).toEqual([
    '输入图 media-5',
    `输入图 tool-${assetId}`,
    '输入图 media-6',
    '库图',
  ]);
});

test('tool images count toward MAX_INPUT_REFS alongside img_ and library refs', async () => {
  const f = await fixture();
  const { assetId } = await seedToolImage(f);
  const libraryId = await promoteAsset(f, '库图');
  const refs = Array.from({ length: 15 }, (_value, index) => `img_ref_${index}`);
  const { execute } = scopeFor(f, (ref) => (refs.includes(ref) ? 1n : undefined));
  await expect(
    execute.execute('too-many', {
      action: 'call',
      tool: 'image_generate',
      input: {
        prompt: 'too many',
        input_image_refs: [...refs, toolImageRef(assetId)],
        library_image_refs: [libraryId],
      },
    }),
  ).rejects.toThrow('at most 16 input images are accepted');
  expect(imageDb(f).select().from(imageSchema.generations).all()).toEqual([]);
  expect(f.service.core.images.list({ q: '', limit: 100, offset: 0 }).total).toBe(1); // library asset only
  expect(f.tasks.scoped('image', 42n).list()).toEqual([]);
  expect(f.calls).toEqual([]);
});

test('a retained tool image stays usable across invocations until the context evicts it', async () => {
  const f = await fixture();
  const { assetId, header } = await seedToolImage(f, { invocationId: 7n });
  const now = new Date().toISOString();
  f.store.db
    .prepare(
      "INSERT INTO invocations (id, bucket_id, conversation_id, state, config_hash, prompt_version, created_at) VALUES (?, ?, ?, 'completed', 'test', 1, ?)",
    )
    .run(8, 1, 42, now);
  const later = scopeFor(f, undefined, 8n);
  await later.execute.execute('generate-later', {
    action: 'call',
    tool: 'image_generate',
    input: { prompt: 'reuse the retained reference', input_image_refs: [toolImageRef(assetId)] },
  });
  expect(imageDb(f).select().from(imageSchema.generations).all()).toHaveLength(1);

  new ConversationContextStore(f.store).clear(header);
  await expect(
    later.execute.execute('generate-after-eviction', {
      action: 'call',
      tool: 'image_generate',
      input: { prompt: 'stale reference', input_image_refs: [toolImageRef(assetId)] },
    }),
  ).rejects.toThrow(/tool image reference .* is not authorized/);
  expect(imageDb(f).select().from(imageSchema.generations).all()).toHaveLength(1);
  expect(f.store.orm.select({ errorCode: toolCalls.errorCode }).from(toolCalls).all().at(-1)).toEqual({
    errorCode: 'image_tool_ref_unauthorized',
  });
});

test('a later retained row sharing a toolCallId still authorizes its own tool image', async () => {
  const f = await fixture();
  const first = await seedToolImage(f, { seed: 1, toolCallId: 'shared_profile_call' });
  const second = await seedToolImage(f, { seed: 2, toolCallId: 'shared_profile_call' });
  expect(second.assetId).not.toBe(first.assetId);
  const { execute } = scopeFor(f);
  await execute.execute('generate-second-row', {
    action: 'call',
    tool: 'image_generate',
    input: { prompt: 'use the later image', input_image_refs: [toolImageRef(second.assetId)] },
  });
  const generation = imageDb(f).select().from(imageSchema.generations).get();
  expect(generation?.snapshot.imageAssets.map((asset) => asset.name)).toEqual([`输入图 tool-${second.assetId}`]);
});

test('bridge re-authorizes cached tool images immediately before creating a generation', async () => {
  const f = await fixture();
  const { assetId, header } = await seedToolImage(f);
  const submit = (toolCallId: string, prompt: string) =>
    f.bridge.submit({
      conversationId: 42n,
      invocationId: null,
      toolCallId,
      authoredPrompt: prompt,
      modelId: undefined,
      aspectRatio: undefined,
      resolution: undefined,
      outputSize: undefined,
      outputCount: 1,
      inputImages: [{ kind: 'toolImage', assetId }],
      libraryAssetIds: [],
      extendedData: undefined,
    });
  await submit('cache-fill', 'first');
  expect(imageDb(f).select().from(imageSchema.generations).all()).toHaveLength(1);
  expect(f.tasks.scoped('image', 42n).list()).toHaveLength(1);

  new ConversationContextStore(f.store).clear(header);
  // The conversion is cached, so only the synchronous final gate can refuse.
  await expect(submit('after-eviction', 'second')).rejects.toMatchObject({
    code: 'image_tool_ref_unauthorized',
  });
  await expect(submit('after-eviction-2', 'third')).rejects.toBeInstanceOf(AgentToolImageUnavailableError);
  expect(imageDb(f).select().from(imageSchema.generations).all()).toHaveLength(1);
  expect(f.tasks.scoped('image', 42n).list()).toHaveLength(1);
});

test('the final gate rejects a tool image evicted while an earlier input converts', async () => {
  const f = await fixture();
  const { assetId, header } = await seedToolImage(f);
  const resolver = (conversationId: bigint, chatId: bigint) =>
    createToolImageResolver({
      orm: f.store.orm,
      dataDir: f.loaded.config.data_dir,
      conversationId,
      chatId,
    });
  const bridge = createImageBridge({
    service: f.service,
    store: f.store,
    tasks: f.tasks,
    prepareInputImage: async () => {
      new ConversationContextStore(f.store).clear(header);
      const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#010203' } })
        .png()
        .toBuffer();
      return { base64: png.toString('base64'), mime: 'image/png' };
    },
    prepareToolImage: async ({ conversationId, chatId, assetId: id, signal }) => {
      const resolved = resolver(conversationId, chatId).resolveAsset(id);
      if (resolved === undefined) {
        throw new AgentToolImageUnavailableError();
      }
      return await readToolImageAsBase64(resolved, signal);
    },
    authorizeToolImages: ({ conversationId, chatId, assetIds }) => {
      const r = resolver(conversationId, chatId);
      return assetIds.every((id) => r.authorizeAsset(id));
    },
  });
  try {
    await expect(
      bridge.submit({
        conversationId: 42n,
        invocationId: null,
        toolCallId: 'mid-conversion',
        authoredPrompt: 'p',
        modelId: undefined,
        aspectRatio: undefined,
        resolution: undefined,
        outputSize: undefined,
        outputCount: 1,
        inputImages: [
          { kind: 'toolImage', assetId },
          { kind: 'media', mediaId: 1n },
        ],
        libraryAssetIds: [],
        extendedData: undefined,
      }),
    ).rejects.toMatchObject({ code: 'image_tool_ref_unauthorized' });
    expect(imageDb(f).select().from(imageSchema.generations).all()).toEqual([]);
    expect(f.tasks.scoped('image', 42n).list()).toEqual([]);
    expect(f.calls).toEqual([]);
  } finally {
    bridge.stop();
  }
});

test('aborting during input conversion stops before creating a generation or task', async () => {
  const f = await fixture();
  const controller = new AbortController();
  const bridge = createImageBridge({
    service: f.service,
    store: f.store,
    tasks: f.tasks,
    prepareInputImage: async () => {
      controller.abort();
      const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#010203' } })
        .png()
        .toBuffer();
      return { base64: png.toString('base64'), mime: 'image/png' };
    },
    authorizeToolImages: () => true,
    prepareToolImage: async () => {
      throw new Error('unexpected tool image preparation');
    },
  });
  try {
    await expect(
      bridge.submit(
        {
          conversationId: 42n,
          invocationId: null,
          toolCallId: 'call-aborted-during-conversion',
          authoredPrompt: 'p',
          modelId: undefined,
          aspectRatio: undefined,
          resolution: undefined,
          outputSize: undefined,
          outputCount: 1,
          inputImages: [{ kind: 'media', mediaId: 1n }],
          libraryAssetIds: [],
          extendedData: undefined,
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(imageDb(f).select().from(imageSchema.generations).all()).toEqual([]);
    expect(f.tasks.scoped('image', 42n).list()).toEqual([]);
    expect(f.calls).toEqual([]);
  } finally {
    bridge.stop();
  }
});
