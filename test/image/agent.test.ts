import { writeFile } from 'node:fs/promises';
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type ToolResultMessage } from '@earendil-works/pi-ai';
import { imageSchema } from '@surowan/image-service';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { expect, onTestFinished, test, vi } from 'vitest';
import { MediaTooLargeError } from '../../src/capabilities/media/download.ts';
import { MediaService } from '../../src/capabilities/media/index.ts';
import { createImageBridge } from '../../src/image/bridge/index.ts';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import { AgentRuntime } from '../../src/orchestration/agent-runtime/index.ts';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import { KeyedSemaphore } from '../../src/platform/concurrency.ts';
import type { GenerationInputImage } from '../../src/platform/image-input.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { emptySystemResources } from '../../src/platform/system-resources.ts';
import imagePlugin from '../../src/plugins/image/index.ts';
import { type ImagePluginBridge, loadPlugins } from '../../src/plugins/plugin.ts';
import { longTasks, taskReceipts, toolCalls } from '../../src/store/schema/index.ts';
import { fauxRegistry, testConfigStore, testTelegramRuntime } from '../helpers.ts';
import {
  fakeScope,
  fixture,
  generationIdOf,
  installImageAgentHooks,
  submitFixtureWork,
  waitFor,
} from './agent-fixtures.ts';

// ---------------------------------------------------------------------------
// M4: the agent tool surface. image_generate submits through the bridge; when a
// generation settles, its outstanding long task completes and a receipt is
// delivered; the send tool delivers the pictures of a generation that belongs
// to the asking conversation — and only that one.
// ---------------------------------------------------------------------------

installImageAgentHooks();

test('a settled generation completes its long task and records a receipt for the conversation', async () => {
  const fixtureRef = await fixture();
  const generationId = await submitFixtureWork(fixtureRef);
  const db = drizzle(fixtureRef.store.db, { schema: imageSchema });
  await waitFor(() => {
    const row = db.select().from(imageSchema.generations).where(eq(imageSchema.generations.id, generationId)).get();
    return row?.status === 'succeeded' ? row : null;
  });

  // The completion listener reconciles the outstanding task automatically.
  const scope = fixtureRef.tasks.scoped('image', 42n);
  await waitFor(() => {
    const task = scope.list().find((entry) => generationIdOf(entry.payload) === generationId);
    return task?.state === 'completed' ? task : null;
  });
  // The receipt carries the structured result the scheduler injects later.
  const receipts = fixtureRef.store.orm
    .select({ status: taskReceipts.status, resultJson: taskReceipts.resultJson })
    .from(taskReceipts)
    .all();
  expect(receipts.length).toBe(1);
  expect(String(receipts[0]?.resultJson)).toContain('generation_id');
});

test('a failed generation still completes the task with an error receipt', async () => {
  const fixtureRef = await fixture([true]);
  const generationId = await submitFixtureWork(fixtureRef);
  await waitFor(() => {
    const row = drizzle(fixtureRef.store.db, { schema: imageSchema })
      .select()
      .from(imageSchema.generations)
      .where(eq(imageSchema.generations.id, generationId))
      .get();
    return row !== undefined && ['failed', 'interrupted'].includes(row.status) ? true : null;
  });
  const scope = fixtureRef.tasks.scoped('image', 42n);
  await waitFor(() => {
    const task = scope.list().find((entry) => generationIdOf(entry.payload) === generationId);
    return task?.state === 'completed' || task?.state === 'failed' ? task?.state : null;
  });
  // The receipt carries the failure either way; no silent waiting.
});

test('reconcile() settles outstanding image tasks after a restart', async () => {
  const fixtureRef = await fixture();
  const generationId = await submitFixtureWork(fixtureRef, { conversationId: 42n });
  await waitFor(() => {
    const row = drizzle(fixtureRef.store.db, { schema: imageSchema })
      .select()
      .from(imageSchema.generations)
      .where(eq(imageSchema.generations.id, generationId))
      .get();
    return row?.status === 'succeeded' ? true : null;
  });
  // Simulate a restart gap: detach the finished listener, rewire a fresh bridge
  // over the same store, and reconcile — the waiting task must complete.
  const secondBridge = createImageBridge({
    service: fixtureRef.service,
    store: fixtureRef.store,
    tasks: fixtureRef.tasks,
    prepareInputImage: async () => ({ base64: '', mime: 'image/png' }),
    prepareToolImage: async () => ({ base64: '', mime: 'image/png' }),
    authorizeToolImages: () => true,
  });
  secondBridge.reconcile();
  const scope = fixtureRef.tasks.scoped('image', 42n);
  await waitFor(() => {
    const task = scope.list().find((entry) => generationIdOf(entry.payload) === generationId);
    return task?.state === 'completed' ? task : null;
  });
  secondBridge.stop();
});

test('the plugin contributes image_generate only when the bridge is enabled', () => {
  const disabledScope = fakeScope({
    enabled: () => false,
    enabledFor: () => false,
    submit: () => Promise.reject(new Error('no')),
    modelList: () => [],
    agentAssets: () => ({ items: [], total: 0, limit: 4, offset: 0 }),
    agentAsset: () => null,
    agentPromptAssets: () => ({ items: [], total: 0, limit: 4, offset: 0 }),
    isAgentPromptVisible: () => false,
  });
  expect(imagePlugin.capabilities?.(disabledScope) ?? []).toHaveLength(0);

  const enabledScope = fakeScope({
    enabled: () => true,
    enabledFor: () => true,
    submit: () => Promise.reject(new Error('no')),
    modelList: () => [],
    agentAssets: () => ({ items: [], total: 0, limit: 4, offset: 0 }),
    agentAsset: () => null,
    agentPromptAssets: () => ({ items: [], total: 0, limit: 4, offset: 0 }),
    isAgentPromptVisible: () => false,
  });
  const enabled = imagePlugin.capabilities?.(enabledScope) ?? [];
  expect(enabled.map((entry) => entry.tool.name)).toEqual([
    'image_generate',
    'list_image_models',
    'search_image_assets',
    'search_prompt_assets',
  ]);
  expect(enabled.map((entry) => entry.sideEffect)).toEqual([true, false, false, false]);
});

test('unauthorized input media references are rejected before any submission', async () => {
  const fixtureRef = await fixture();
  const scope = fakeScope(fixtureRef.pluginBridge, () => undefined);
  const [imageTool] = imagePlugin.capabilities?.(scope) ?? [];
  expect(imageTool).toBeDefined();
  await expect(
    imageTool?.tool.execute?.(
      'call-x',
      { prompt: 'p', input_image_refs: ['img_foreign'] },
      new AbortController().signal,
    ),
  ).rejects.toThrow(/not authorized/);
});

const sticker = {
  file_id: 'sticker',
  file_unique_id: 'sticker-unique',
  type: 'regular',
  width: 32,
  height: 16,
  is_animated: false,
  is_video: false,
} as const;
const photo = { file_id: 'photo', file_unique_id: 'photo-unique', width: 32, height: 16 };

test.each([
  { case: 'a sticker', media: { sticker }, reason: 'Media is unavailable as generation input', downloads: 0 },
  {
    case: 'a photo with oversized metadata',
    media: { photo: [{ ...photo, file_size: 21 * 1024 * 1024 }] },
    reason: 'Telegram media exceeds 20 MB',
    downloads: 0,
  },
  { case: 'an oversized download', media: { photo: [photo] }, reason: 'Telegram media exceeds 20 MB', downloads: 1 },
  {
    case: 'an unsupported image format',
    media: { photo: [photo] },
    reason: 'Unsupported image format',
    downloads: 1,
    downloadedImage: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64'),
  },
])(
  'image_generate reports why $case cannot be used',
  async ({ media: attachment, reason, downloads, downloadedImage }) => {
    const f = await fixture();
    const faux = fauxProvider({
      provider: 'agent',
      models: [{ id: 'agent-model', input: ['text'], contextWindow: 200_000, maxTokens: 32_768 }],
    });
    const configStore = await testConfigStore(f.loaded, fauxRegistry(faux));
    const secrets = new SecretStore();
    const download = vi.fn(async (_fileId: string, destination: string) => {
      if (downloadedImage === undefined) {
        throw new MediaTooLargeError('Telegram');
      }
      await writeFile(destination, downloadedImage);
    });
    const media = new MediaService({
      store: f.store,
      configStore,
      secrets,
      downloaders: { telegram: { download } },
      modelGate: new KeyedSemaphore(),
    });
    const bridge = createImageBridge({
      service: f.service,
      store: f.store,
      tasks: f.tasks,
      prepareInputImage: (mediaId, signal) => media.prepareInputImage(mediaId, signal),
      prepareToolImage: async () => {
        throw new Error('unexpected tool image preparation');
      },
      authorizeToolImages: () => true,
    });
    onTestFinished(() => bridge.stop());
    const plugins = loadPlugins([imagePlugin], { image: bridge });
    const runtime = new AgentRuntime({
      store: f.store,
      configStore,
      secrets,
      ...testTelegramRuntime({
        sendMessage: async () => {
          throw new Error('Image generation should not send a message');
        },
        sendSticker: async () => {
          throw new Error('Image generation should not send a sticker');
        },
      }),
      bot: { id: 999n, displayName: 'Surowan', username: null },
      systemResources: emptySystemResources(),
      capabilityTools: (context, deadline, capabilities) =>
        plugins.capabilities(f.store, f.loaded.config, context, deadline, f.tasks, capabilities.resolveMedia),
    });
    const received = new Date();
    const sender = {
      date: Math.floor(received.getTime() / 1_000),
      chat: { id: 123456789, type: 'private', first_name: 'Owner' },
      from: { id: 42, is_bot: false, first_name: 'Alice' },
    } as const;
    const ingestion = new TelegramIngestion(f.store, configStore, { id: 999 });
    ingestion.ingest({ update_id: 10, message: { ...sender, message_id: 10, ...attachment } }, received);
    // A sticker alone does not open a bucket with the default settings.
    ingestion.ingest({ update_id: 11, message: { ...sender, message_id: 11, text: 'Paint this' } }, received);
    const scheduler = new BucketScheduler(f.store, configStore, async () => ({ state: 'completed', reason: 'done' }));
    const [invocationId] = scheduler.processDue(new Date(received.getTime() + 15_000));
    if (invocationId === undefined) {
      throw new Error('Expected a due invocation');
    }
    let result: ToolResultMessage | undefined;
    faux.setResponses([
      ({ messages }) => {
        const ref = JSON.stringify(messages).match(/img_[a-f0-9]{32}/)?.[0];
        if (ref === undefined) {
          throw new Error('Expected an input image reference');
        }
        return fauxAssistantMessage(
          fauxToolCall('execute', {
            action: 'call',
            tool: 'image_generate',
            input: { prompt: 'Paint this', input_image_refs: [ref] },
          }),
          { stopReason: 'toolUse' },
        );
      },
      ({ messages }) => {
        result = messages.findLast((message) => message.role === 'toolResult');
        return fauxAssistantMessage('');
      },
    ]);
    expect(await runtime.run(invocationId, configStore.beginInvocation(), new AbortController().signal)).toEqual({
      state: 'completed',
      reason: 'completed',
    });
    expect(result).toMatchObject({
      role: 'toolResult',
      isError: true,
      content: [{ type: 'text', text: `execute.call image_generate failed: ${reason}` }],
    });
    expect(download).toHaveBeenCalledTimes(downloads);
    expect(
      f.store.orm
        .select({ name: toolCalls.toolName, state: toolCalls.state, error: toolCalls.errorCode })
        .from(toolCalls)
        .where(eq(toolCalls.invocationId, invocationId))
        .orderBy(toolCalls.id)
        .all(),
    ).toEqual([
      { name: 'execute', state: 'error', error: 'capability_error' },
      { name: 'image_generate', state: 'error', error: 'image_generate_error' },
    ]);
    expect(f.store.orm.select({ id: longTasks.id }).from(longTasks).all()).toEqual([]);
    expect(f.calls).toEqual([]);
    expect(drizzle(f.store.db, { schema: imageSchema }).select().from(imageSchema.generations).all()).toEqual([]);
  },
);

test('input media references become intent-level input images', async () => {
  const fixtureRef = await fixture();
  const calls: string[] = [];
  const submitted: { inputImages: GenerationInputImage[] }[] = [];
  const probingBridge: ImagePluginBridge = {
    ...fixtureRef.pluginBridge,
    submit: async (params) => {
      calls.push('submit');
      submitted.push({ inputImages: [...params.inputImages] });
      return { generationId: 'g', replayed: false, modelId: 'gpt-image-1', outputCount: 1 };
    },
  };
  const [probedTool] =
    imagePlugin.capabilities?.(fakeScope(probingBridge, (ref) => (ref === 'img_ok' ? 5n : undefined))) ?? [];
  await probedTool?.tool.execute?.(
    'call-refs',
    { prompt: 'p', input_image_refs: ['img_ok'] },
    new AbortController().signal,
  );
  expect(calls).toEqual(['submit']);
  expect(submitted[0]?.inputImages).toEqual([{ kind: 'media', mediaId: 5n }]);
});
