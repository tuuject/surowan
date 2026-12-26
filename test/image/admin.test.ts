import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOpenRouterAdapter, imageAssetSources, imageSchema } from '@surowan/image-service';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readConfigRevision, writeConfigEdits } from '../../src/adapters/local-monolith/config/file.ts';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { ConfigReloader } from '../../src/adapters/local-monolith/config/reload.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { AgentModelSwitcher } from '../../src/platform/models/switch.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { prepareImageConfig } from '../../src/plugins/image/background.ts';
import { createImageBridge } from '../../src/plugins/image/bridge/index.ts';
import { createImageAdminHandler, type ImageAdminResponse } from '../../src/plugins/image/panel/handler.ts';
import { createImageService } from '../../src/plugins/image/service.ts';
import { pluginTasks } from '../../src/plugins/services.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';
import { chats, conversations } from '../../src/store/schema/index.ts';
import { noToolImages } from '../fixtures/image-plugin.ts';
import { testConfigJsonc, testConfigStore, writeTestConfig, writeTestKeychain } from '../helpers.ts';

// ---------------------------------------------------------------------------
// M5: the Admin panel's image API — asset management, resolve preview,
// submissions with an admin actor, generation audit, and the enable/disable
// switch that writes the image section through the config edit path.
// ---------------------------------------------------------------------------

const cleanup: Array<() => void | Promise<void>> = [];
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'surowan-image-admin-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
});

afterEach(async () => {
  // Teardown runs LIFO: fixture resources (worker, connection) release before the
  // temp directory is removed. Deleting first would fail with EBUSY on Windows
  // while SQLite still holds the database file. Every step still runs when an
  // earlier one fails, and the first failure is rethrown.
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

async function fixture(): Promise<{
  handle: ReturnType<typeof createImageAdminHandler>;
  applyImageConfig: (body: Record<string, unknown>) => Promise<ImageAdminResponse>;
  configPath: string;
  store: SqliteStore;
  service: ReturnType<typeof createImageService>;
}> {
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, () => undefined),
  );
  await writeTestKeychain(directory, {});
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  cleanup.push(() => store.close());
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
  const service = createImageService(store, loaded.config, {
    providerAdapter: createOpenRouterAdapter({
      fetchImpl: async () => {
        const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } } })
          .png()
          .toBuffer();
        return new Response(
          JSON.stringify({ created: 0, data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }] }),
          { status: 200 },
        );
      },
    }),
  });
  cleanup.push(() => service.stop());
  const tasks = new LongTaskService(store.orm, () => undefined);
  const bridge = createImageBridge({
    service,
    orm: store.orm,
    tasks: pluginTasks(tasks, 'image'),
    toolImages: noToolImages,
  });
  cleanup.push(() => bridge.stop());
  const storeForConfig = await testConfigStore(loaded);
  const reloader = new ConfigReloader({
    loaded,
    store: storeForConfig,
    modelSwitcher: new AgentModelSwitcher(storeForConfig),
    secrets: new SecretStore(keychainPath(configPath)),
    pluginConfig: {
      prepareConfig: (candidate) => prepareImageConfig(service, candidate, new SecretStore(keychainPath(configPath))),
    },
    validateAgentModel: () => undefined,
    onPublished: () => undefined,
  });
  const secrets = new SecretStore(keychainPath(configPath));
  const handle = createImageAdminHandler({
    service,
    bridge,
    timezone: () => storeForConfig.current().config.timezone,
  });
  const applyImageConfig = async (body: Record<string, unknown>): Promise<ImageAdminResponse> => {
    const enabled = body.enabled;
    if (typeof enabled !== 'boolean') {
      return { kind: 'json', status: 400, body: { error: 'invalid_body' } };
    }
    const revision = await readConfigRevision(configPath);
    if (!enabled) {
      await writeConfigEdits(configPath, [{ path: ['image'], value: undefined }], revision);
    } else {
      const credentials = body.credentials as Record<string, string>;
      const models = body.models;
      const refs: Record<string, { jar: string }> = {};
      for (const [name, plaintext] of Object.entries(credentials)) {
        refs[name] = { jar: name };
        secrets.remember(plaintext);
      }
      await writeConfigEdits(
        configPath,
        [
          { path: ['image', 'credentials'], value: refs, keys: credentials },
          { path: ['image', 'models'], value: models },
        ],
        revision,
      );
    }
    const applied = await reloader.reloadFromFile();
    return { kind: 'json', status: 200, body: { enabled: bridge.enabled(), applied: applied.ok } };
  };
  return { handle, applyImageConfig, configPath, store, service };
}

function url(path: string): URL {
  return new URL(`http://admin.local/api/${path}`);
}

function segmentsOf(path: string): readonly string[] {
  const withoutQuery = path.split('?')[0] ?? path;
  return withoutQuery.split('/').filter((segment) => segment.length > 0);
}

async function call(
  fixtureRef: Awaited<ReturnType<typeof fixture>>,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown; bytes?: Uint8Array }> {
  const request = new Request(url(path), {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await fixtureRef.handle(
    request,
    segmentsOf(path),
    url(path),
    { username: 'ops' },
    (maxBytes) => readBody(request, maxBytes),
    fixtureRef.applyImageConfig,
  );
  if (response.kind === 'content') {
    return { status: response.status, body: null, bytes: response.bytes };
  }
  return { status: response.status, body: response.kind === 'json' ? response.body : null };
}

async function readBody(request: Request, maxBytes?: number): Promise<Record<string, unknown>> {
  void maxBytes;
  return (await request.json()) as Record<string, unknown>;
}

test('status reports disabled until the section is written, then enabled', async () => {
  const fixtureRef = await fixture();
  const before = await call(fixtureRef, 'GET', 'image/status');
  expect(before.body).toEqual({ enabled: false, models: [] });

  const enable = await fixtureRef.applyImageConfig({
    enabled: true,
    credentials: { openrouter: 'sk-live-1' },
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
  });
  expect(enable.kind === 'json' && enable.body).toEqual({ enabled: true, applied: true });

  // The file keeps only the SecretRef name; the plaintext lands in the jar.
  const file = await readFile(fixtureRef.configPath, 'utf8');
  expect(file).toContain('"jar": "openrouter"');
  expect(file).not.toContain('sk-live-1');
  const jar = (
    JSON.parse(await readFile(keychainPath(fixtureRef.configPath), 'utf8')) as {
      entries: Record<string, { value: string }>;
    }
  ).entries;
  expect(jar.openrouter?.value).toBe('sk-live-1');

  const after = await call(fixtureRef, 'GET', 'image/status');
  expect((after.body as { enabled: boolean }).enabled).toBe(true);
});

test('asset CRUD and binary content round-trip through the handler', async () => {
  const fixtureRef = await fixture();
  const created = await call(fixtureRef, 'POST', 'image/prompts', {
    name: '水彩风格',
    body: '柔和的水彩画风，高留白',
    category: 'style',
  });
  expect(created.status).toBe(201);
  const promptId = (created.body as { id: string }).id;

  const listed = await call(fixtureRef, 'GET', 'image/prompts?q=水彩');
  expect((listed.body as { items: { id: string }[] }).items.map((item) => item.id)).toContain(promptId);
  // The panel's API types are written against these field names; the browser
  // suite mocks this API, so this is where a rename would be caught.
  expect((listed.body as { items: unknown[] }).items.find((item) => (item as { id: string }).id === promptId)).toEqual(
    expect.objectContaining({ createdAt: expect.any(String), updatedAt: expect.any(String), category: 'style' }),
  );

  const updated = await call(fixtureRef, 'PUT', `image/prompts/${promptId}`, { description: '柔和' });
  expect((updated.body as { description: string }).description).toBe('柔和');

  const png = await sharp({ create: { width: 6, height: 6, channels: 3, background: { r: 2, g: 4, b: 6 } } })
    .png()
    .toBuffer();
  const uploaded = await call(fixtureRef, 'POST', 'image/images', {
    name: '参考图',
    base64: png.toString('base64'),
    mime: 'image/png',
  });
  expect(uploaded.status).toBe(201);
  const assetId = (uploaded.body as { id: string }).id;
  const images = await call(fixtureRef, 'GET', 'image/images');
  expect((images.body as { items: unknown[] }).items.find((item) => (item as { id: string }).id === assetId)).toEqual(
    expect.objectContaining({
      source: 'upload',
      generationId: null,
      outputIndex: null,
      createdAt: expect.any(String),
      mime: 'image/png',
      width: 6,
      height: 6,
    }),
  );

  const content = await call(fixtureRef, 'GET', `image/images/${assetId}/content`);
  expect(content.status).toBe(200);
  expect(content.bytes?.length).toBeGreaterThan(0);

  const archived = await call(fixtureRef, 'DELETE', `image/prompts/${promptId}`);
  expect(archived.body).toEqual({ status: 'archived' });
  const gone = await call(fixtureRef, 'GET', `image/prompts/${promptId}`);
  expect(gone.status).toBe(404);
});

test('the image list keeps only the requested sources', async () => {
  const fixtureRef = await fixture();
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#123456' } })
    .png()
    .toBuffer();
  for (const source of imageAssetSources) {
    await fixtureRef.service.core.images.create({
      name: `${source} 图`,
      base64: png.toString('base64'),
      mime: 'image/png',
      description: '',
      category: '',
      source,
    });
  }
  const sources = async (query: string) => {
    const { status, body } = await call(fixtureRef, 'GET', `image/images?${query}`);
    expect(status, query).toBe(200);
    const page = body as { items: { source: string }[]; total: number };
    return { sources: page.items.map((item) => item.source).sort(), total: page.total };
  };

  expect(await sources('source=chat')).toEqual({ sources: ['chat'], total: 1 });
  expect(await sources('source=upload,chat')).toEqual({ sources: ['chat', 'upload'], total: 2 });
  expect(await sources('source=upload,chat&q=chat')).toEqual({ sources: ['chat'], total: 1 });
  // The total counts matches, not the page.
  expect((await sources('source=upload,chat&limit=1')).total).toBe(2);
  // An empty filter means "no filter", as on the generation list.
  expect((await sources('source=')).total).toBe(imageAssetSources.length);
  expect((await sources('')).total).toBe(imageAssetSources.length);

  for (const query of ['source=admin', 'source=upload,', 'source=upload,nope']) {
    const refused = await call(fixtureRef, 'GET', `image/images?${query}`);
    expect(refused, query).toMatchObject({ status: 400, body: { error: 'invalid_query' } });
  }
});

test('admin submissions run under an admin actor and appear in the audit list', async () => {
  const fixtureRef = await fixture();
  await fixtureRef.applyImageConfig({
    enabled: true,
    credentials: { openrouter: 'sk-live-1' },
    models: [
      {
        id: 'm1',
        name: 'M1',
        provider: 'openrouter',
        upstreamModel: 'openai/gpt-image-1',
        credentialRef: 'openrouter',
        providerTag: 'openai',
        capabilities: {
          imageInput: false,
          maxInputImages: 0,
          maxOutputs: 4,
          aspectRatios: ['auto'],
          resolutionClasses: ['auto'],
        },
      },
    ],
  });

  const submitted = await call(fixtureRef, 'POST', 'image/generations', {
    prompt: 'a lighthouse',
    model_id: 'm1',
    idempotency_key: 'ops-1',
  });
  expect([200, 201]).toContain(submitted.status);
  const generationId = (submitted.body as { generation: { id: string } }).generation.id;

  // Same key replays instead of re-billing.
  const replay = await call(fixtureRef, 'POST', 'image/generations', {
    prompt: 'a lighthouse',
    model_id: 'm1',
    idempotency_key: 'ops-1',
  });
  expect((replay.body as { replayed: boolean }).replayed).toBe(true);

  const detail = await call(fixtureRef, 'GET', `image/generations/${generationId}`);
  const record = detail.body as { source: string; actorName: string; outputs: { id: string }[] };
  expect(record.source).toBe('admin');
  expect(record.actorName).toBe('ops');

  const db = drizzle(fixtureRef.store.db, { schema: imageSchema });
  const deadline = Date.now() + 8000;
  for (;;) {
    const row = db.select().from(imageSchema.generations).where(eq(imageSchema.generations.id, generationId)).get();
    if (row?.status === 'succeeded') {
      break;
    }
    if (Date.now() > deadline) {
      throw new Error('generation did not finish');
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  const list = await call(fixtureRef, 'GET', 'image/generations');
  const ids = (list.body as { items: { id: string }[] }).items.map((item) => item.id);
  expect(ids).toContain(generationId);
});
