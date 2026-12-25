import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, type FauxProviderHandle, fauxProvider } from '@earendil-works/pi-ai';
import { createOpenRouterAdapter, type ImageAsset } from '@surowan/image-service';
import sharp from 'sharp';
import { afterEach, beforeEach, expect } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { imageGenerationService } from '../../src/plugins/image/background.ts';
import { createImageBridge, type ImageBridge } from '../../src/plugins/image/bridge/index.ts';
import { createImageService, type ImageService } from '../../src/plugins/image/service.ts';
import { pluginTasks } from '../../src/plugins/services.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import type { BusinessStore } from '../../src/store/store.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { noToolImages, startImagePlugins } from '../fixtures/image-plugin.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig, writeTestKeychain } from '../helpers.ts';

// Shared by the `asset-extract*.test.ts` files: the real AdminServer over a real store, with Faux
// providers standing in for the tool model.

const PASSWORD = '{{SECRET_ninwukxs}}';

const cleanup: Array<() => void | Promise<void>> = [];
let directory: string;

/** The temp directory of the running test: where its config file lives. */
export const extractDirectory = (): string => directory;

/** Registers the per-test temp directory and its teardown; call once at the top of a test file. */
export function useExtractFixtures(): void {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'surowan-image-extract-'));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
  });

  afterEach(async () => {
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

export interface ExtractFixture {
  readonly server: AdminServer;
  readonly store: BusinessStore;
  readonly service: ImageService;
  readonly bridge: ImageBridge;
  readonly cookie: string;
  readonly agentFaux: FauxProviderHandle;
  readonly viewerFaux: FauxProviderHandle | undefined;
  upload(name: string): Promise<ImageAsset>;
  modelCalls(): readonly { role: string; state: string; provider: string; model: string; error_code: string | null }[];
}

export interface FixtureOptions {
  /** The inherited (agent) model's input modalities; text-only forces the refusal. */
  readonly agentInput: readonly ('text' | 'image')[];
  /** Adds an image-capable `viewer` provider the one-off override may pick. */
  readonly viewer?: boolean;
  /** Drops the agent model so nothing can be inherited. */
  readonly noAgentModel?: boolean;
}

export async function fixture(options: FixtureOptions): Promise<ExtractFixture> {
  const configPath = join(directory, 'config.jsonc');
  const staticDir = join(directory, 'bundle');
  await mkdir(join(staticDir, 'static'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>admin</title>');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, (config) => {
      config.admin = {
        enabled: true,
        host: '127.0.0.1',
        port: 8899,
        session_ttl_hours: 12,
        static_dir: staticDir.replaceAll('\\', '/'),
      };
      if (options.viewer === true) {
        config.providers.viewer = {
          kind: 'custom',
          base_url: 'https://example.test/v1',
          api: 'openai-responses',
          api_key: { jar: 'agent' },
          models: [
            {
              id: 'viewer-model',
              name: 'Viewer Model',
              reasoning: false,
              input: ['text', 'image'],
              context_window: 128_000,
              max_tokens: 8_192,
              cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
            },
          ],
        };
      }
      if (options.noAgentModel === true) {
        // An incomplete triple means there is no tool model to inherit.
        Reflect.deleteProperty(config.agent, 'model');
      }
    }),
  );
  await writeTestKeychain(directory, {});
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  cleanup.push(() => store.close());
  const service = createImageService(store, loaded.config, {
    providerAdapter: createOpenRouterAdapter({
      fetchImpl: async () =>
        new Response(JSON.stringify({ created: 0, data: [{ b64_json: 'AAAA', media_type: 'image/png' }] }), {
          status: 200,
        }),
    }),
  });
  cleanup.push(() => service.stop());

  // The registry is the Faux pair; the config file only names what to inherit,
  // and `listActiveImageModels` reads this registry, never the file.
  const models = createModels();
  const agentFaux = fauxProvider({
    provider: 'agent',
    models: [
      {
        id: 'agent-model',
        name: 'Agent Model',
        reasoning: true,
        input: [...options.agentInput],
        contextWindow: 200_000,
        maxTokens: 32_768,
      },
    ],
  });
  models.setProvider(agentFaux.provider);
  let viewerFaux: FauxProviderHandle | undefined;
  if (options.viewer === true) {
    viewerFaux = fauxProvider({
      provider: 'viewer',
      models: [
        {
          id: 'viewer-model',
          name: 'Viewer Model',
          reasoning: false,
          input: ['text', 'image'],
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
      ],
    });
    models.setProvider(viewerFaux.provider);
  }
  const configStore = await testConfigStore(loaded, { models, visionModel: undefined });
  const secrets = new SecretStore(keychainPath(configPath));
  // The full admin image surface: extraction plus the asset updates the panel
  // saves its suggestions through.
  const tasks = new LongTaskService(store.orm, () => undefined);
  const bridge = createImageBridge({
    service,
    orm: store.orm,
    tasks: pluginTasks(tasks, 'image'),
    toolImages: noToolImages,
  });
  cleanup.push(() => bridge.stop());
  const plugins = await startImagePlugins(imageGenerationService({ service, bridge, secrets }), {
    store,
    configStore,
    tasks,
  });
  const server = new AdminServer({ store, configStore, secrets, pluginPanel: plugins.panel });
  await createAdminAccount(store.orm, { username: 'ops', password: PASSWORD });
  const setup = await server.handle(
    new Request('http://admin.test/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ops', password: PASSWORD }),
    }),
  );
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  expect(setup.status).toBe(200);
  return {
    server,
    store,
    service,
    bridge,
    cookie,
    agentFaux,
    viewerFaux,
    upload: async (name: string) =>
      service.core.images.create({
        name,
        base64: (
          await sharp({ create: { width: 6, height: 6, channels: 3, background: '#112233' } })
            .png()
            .toBuffer()
        ).toString('base64'),
        mime: 'image/png',
        description: '',
        category: '',
        source: 'upload',
      }),
    modelCalls: () =>
      store.db
        .prepare<[], { role: string; state: string; provider: string; model: string; error_code: string | null }>(
          'SELECT role, state, provider, model, error_code FROM model_calls ORDER BY id',
        )
        .all(),
  };
}

export function extractRequest(id: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://admin.test/api/image/images/${id}/extract`, {
    method: 'POST',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
