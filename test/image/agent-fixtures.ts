import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createImageConfigSnapshot, createOpenRouterAdapter, type ModelDefinition } from '@surowan/image-service';
import sharp from 'sharp';
import { afterEach, beforeEach, expect } from 'vitest';
import { type LoadedConfig, loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { createExecuteTool } from '../../src/capabilities/execute-tool.ts';
import { createToolImageResolver } from '../../src/capabilities/media/tool-images.ts';
import { noMemoReads } from '../../src/platform/invocation-context.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { imageCapabilities, prepareImageConfig } from '../../src/plugins/image/background.ts';
import { createImageBridge, type ImageToolBridge } from '../../src/plugins/image/bridge/index.ts';
import type { SubmitParams } from '../../src/plugins/image/bridge/submission.ts';
import { createImageService } from '../../src/plugins/image/service.ts';
import type { ServiceInvocationScope } from '../../src/plugins/service.ts';
import { pluginTasks } from '../../src/plugins/services.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { buckets, chats, conversations, invocations } from '../../src/store/schema/index.ts';
import { createToolAudit } from '../../src/store/tool-audit.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig, writeTestKeychain } from '../helpers.ts';

// Shared fixtures for the image-agent suites: temp-directory lifecycle, the
// bridge/service fixture, and helpers that drive and observe generations.

const cleanup: Array<() => void | Promise<void>> = [];
let directory: string;

/** Registers the shared temp-directory lifecycle; call once at module top level. */
export function installImageAgentHooks(): void {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'surowan-image-agent-'));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
  });

  afterEach(async () => {
    // Stop workers before closing their borrowed database or removing its files.
    let failure: unknown;
    for (const close of cleanup.splice(0).reverse()) {
      try {
        await close();
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) {
      throw failure;
    }
  });
}

export type ProviderCall = { headers: Record<string, string>; body: unknown };

export type ImageAgentFixture = {
  loaded: LoadedConfig;
  store: SqliteStore;
  service: ReturnType<typeof createImageService>;
  bridge: ReturnType<typeof createImageBridge>;
  tasks: LongTaskService;
  calls: ProviderCall[];
};

/**
 * Holds provider call `index` open until the returned promise settles, so a
 * test can keep generations in progress. The signal aborts when the worker
 * stops, which must release the hold for teardown to finish.
 */
export type ProviderHold = (index: number, signal: AbortSignal | undefined) => Promise<void>;

/** Provider sink with a scripted failure plan: index i fails when plan[i] is true. */
function providerSink(calls: ProviderCall[], plan: readonly boolean[] = [], hold?: ProviderHold): typeof fetch {
  return async (_input, init) => {
    const call: ProviderCall = {
      headers: Object.fromEntries(new Headers(init?.headers ?? {}).entries()),
      body: JSON.parse(String(init?.body)),
    };
    // Fixed before the hold: a request admitted meanwhile appends to `calls`.
    const index = calls.push(call) - 1;
    await hold?.(index, init?.signal ?? undefined);
    if (plan[index] === true) {
      return new Response(JSON.stringify({ error: { message: 'upstream exploded' } }), { status: 500 });
    }
    const image = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();
    return new Response(
      JSON.stringify({ created: 0, data: [{ b64_json: image.toString('base64'), media_type: 'image/png' }] }),
      { status: 200 },
    );
  };
}

export async function fixture(plan: readonly boolean[] = [], hold?: ProviderHold): Promise<ImageAgentFixture> {
  const calls: ProviderCall[] = [];
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, (config) => {
      (config as Record<string, unknown>).image = {
        credentials: { openrouter: { jar: 'openrouter' } },
        models: [
          {
            id: 'gpt-image-1',
            name: 'GPT Image 1',
            provider: 'openrouter',
            upstreamModel: 'openai/gpt-image-1',
            credentialRef: 'openrouter',
            providerTag: 'openai',
            capabilities: {
              imageInput: true,
              maxInputImages: 2,
              maxOutputs: 4,
              aspectRatios: ['auto', '1:1'],
              resolutionClasses: ['auto', 'high'],
            },
          },
        ],
      };
    }),
  );
  await writeTestKeychain(directory, { openrouter: 'sk-image-v1' });
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  cleanup.push(() => store.close());
  const service = createImageService(store, loaded.config, {
    providerAdapter: createOpenRouterAdapter({ fetchImpl: providerSink(calls, plan, hold) }),
  });
  cleanup.push(() => service.stop());
  const tasks = new LongTaskService(store.orm, () => undefined);
  const bridge = createImageBridge({
    service,
    orm: store.orm,
    tasks: pluginTasks(tasks, 'image'),
    toolImages: (target) => createToolImageResolver({ orm: store.orm, dataDir: loaded.config.data_dir, ...target }),
  });
  cleanup.push(() => bridge.stop());
  // Task rows reference real conversations; seed chat 100 / conversation 42
  // (and a second conversation 99 for the cross-conversation denial test).
  const now = new Date().toISOString();
  store.orm
    .insert(chats)
    .values({
      hostKind: 'telegram',
      id: 100n,
      hostChatId: 100n,
      canonicalChatId: 100n,
      type: 'private',
      updatedAt: now,
    })
    .run();
  store.orm.insert(conversations).values({ id: 42n, chatId: 100n, createdAt: now, updatedAt: now }).run();
  store.orm
    .insert(conversations)
    .values({ id: 99n, chatId: 100n, messageThreadId: 99n, createdAt: now, updatedAt: now })
    .run();
  store.orm
    .insert(buckets)
    .values({
      id: 1n,
      conversationId: 42n,
      state: 'completed',
      kind: 'realtime',
      firstReceivedAt: now,
      deadlineAt: now,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: now,
    })
    .run();
  store.orm
    .insert(invocations)
    .values({
      id: 7n,
      bucketId: 1n,
      conversationId: 42n,
      state: 'completed',
      configHash: 'test',
      promptVersion: 1n,
      createdAt: now,
      startedAt: now,
      finishedAt: now,
    })
    .run();
  const loadedForStore = await testConfigStore(loaded);
  const reloader = new ConfigReloader({
    loaded,
    store: loadedForStore,
    modelSwitcher: new AgentModelSwitcher(loadedForStore),
    secrets: new SecretStore(keychainPath(configPath)),
    pluginConfig: {
      prepareConfig: (candidate) => prepareImageConfig(service, candidate, new SecretStore(keychainPath(configPath))),
    },
    validateAgentModel: () => undefined,
    onPublished: () => undefined,
  });
  const applied = await reloader.reloadFromFile();
  expect(applied.ok).toBe(true);
  return { loaded, store, service, bridge, tasks, calls };
}

export function generationIdOf(payload: unknown): string | undefined {
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    const value = (payload as Record<string, unknown>).generation_id;
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

export async function waitFor<T>(check: () => T | null | undefined, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value !== null && value !== undefined) {
      return value as T;
    }
    if (Date.now() > deadline) {
      throw new Error('waitFor 超时');
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

/** One submission by the seeded invocation, with nothing chosen but what the test names. */
export function submission(fixtureRef: ImageAgentFixture, params: Partial<SubmitParams> = {}): SubmitParams {
  const conversationId = params.conversationId ?? 42n;
  return {
    conversationId,
    chatId: 100n,
    tasks: fixtureRef.tasks.taskScope('image', conversationId, 7n),
    toolCallId: 'call-1',
    authoredPrompt: 'a quiet harbor at dusk',
    modelId: undefined,
    aspectRatio: undefined,
    resolution: undefined,
    outputSize: undefined,
    outputCount: undefined,
    inputImages: [],
    libraryAssetIds: [],
    extendedData: undefined,
    ...params,
  };
}

export async function submitFixtureWork(
  fixtureRef: ImageAgentFixture,
  params: Partial<SubmitParams> = {},
): Promise<string> {
  return (await fixtureRef.bridge.submit(submission(fixtureRef, params))).generationId;
}

/** A small picture as the host prepares conversation media for generation input. */
export async function inputPicture(): Promise<{ readonly base64: string; readonly mime: string }> {
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 9, g: 9, b: 9 } } })
    .png()
    .toBuffer();
  return { base64: png.toString('base64'), mime: 'image/png' };
}

export interface FakeScopeOptions {
  readonly tasks?: LongTaskService;
  readonly audit?: ServiceInvocationScope['audit'];
  readonly invocationId?: bigint;
  readonly resolveMedia?: (ref: string) => bigint | undefined;
  /** What an authorized `img_` reference reads as; a small picture when absent. */
  readonly readImage?: NonNullable<ServiceInvocationScope['readImage']>;
}

/** What one live invocation of the seeded conversation hands the image tools. */
export function fakeScope(options: FakeScopeOptions = {}): ServiceInvocationScope {
  const { tasks, invocationId = 7n, resolveMedia = () => undefined } = options;
  return {
    context: {
      invocationId,
      conversationId: 42n,
      hostKind: 'telegram',
      language: 'zh-CN',
      hostChatId: 100n,
      internalChatId: 100n,
      threadId: 0n,
      systemPrompt: '',
      userPrompt: '',
      directImages: [],
      visibleSenders: new Map(),
      callerUserId: 1n,
      completion: null,
      omittedNewMessages: 0,
      memoReads: noMemoReads,
    },
    deadline: Date.now() + 60_000,
    audit: options.audit ?? {
      start: () => ({ succeed: () => undefined, fail: () => undefined }),
      reject: () => undefined,
    },
    tasks: (tasks ?? new LongTaskService({} as never)).taskScope('image', 42n, invocationId),
    resolveMedia,
    readImage:
      options.readImage ?? (async (ref) => (resolveMedia(ref) === undefined ? undefined : await inputPicture())),
  };
}

/** The image tools behind the real execute gateway, with a real audit. */
export function imageGateway(
  fixtureRef: ImageAgentFixture,
  options: Omit<FakeScopeOptions, 'tasks' | 'audit'> & { readonly bridge?: ImageToolBridge } = {},
) {
  const { bridge = fixtureRef.bridge, ...scopeOptions } = options;
  const audit = createToolAudit(fixtureRef.store, options.invocationId ?? 7n);
  const scope = fakeScope({ ...scopeOptions, tasks: fixtureRef.tasks, audit });
  return createExecuteTool({ audit, capabilities: imageCapabilities(scope, bridge) });
}

export function modelDirectoryFixture(fixtureRef: ImageAgentFixture) {
  const base = fixtureRef.service.core.config.current().models[0]!;
  const models: ModelDefinition[] = [
    { ...base, description: 'General images: write a natural-language visual description.' },
    {
      ...base,
      id: 'illustration',
      name: 'Illustration',
      description: 'Anime illustrations: use concise, comma-separated visual tags.',
      upstreamModel: 'example/illustration',
      providerTag: 'illustration-provider',
      credentialRef: 'illustration-key',
      capabilities: { ...base.capabilities, imageInput: false, maxInputImages: 0, maxOutputs: 1 },
    },
  ];
  const credentials = { openrouter: 'sk-image-v1', 'illustration-key': 'sk-illustration-fixture' };
  const publish = (next: readonly ModelDefinition[]) =>
    fixtureRef.service.publishConfig(createImageConfigSnapshot({ version: 'directory', models: next, credentials }));
  publish(models);
  return { models, publish, execute: imageGateway(fixtureRef) };
}
