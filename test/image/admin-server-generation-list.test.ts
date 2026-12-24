import type { Generation, GenerationSnapshot } from '@surowan/image-service';
import { expect, test } from 'vitest';
import { imageGenerations } from '../../src/store/schema/index.ts';
import { type Fixture, fixture, installAdminServerHooks } from './admin-server-fixtures.ts';

// ---------------------------------------------------------------------------
// `GET /api/image/generations` over the real Admin API: the wire names of the
// filters, their validation, the timezone of bare timestamps, and the summary
// view. What each filter matches is covered in packages/image-service.
// ---------------------------------------------------------------------------

installAdminServerHooks();

const PORTRAIT = '6f0f1b52-3c1d-4a53-9f0e-0a4de8b0c001';

function snapshot(prompt: string, modelId: string, inputs: readonly { id: string; name: string }[]) {
  return {
    schemaVersion: 1,
    authored: { authoredPrompt: prompt, modelId, outputCount: 1, inputImages: [] },
    resolvedPrompt: prompt,
    finalPrompt: prompt,
    promptAssets: [],
    imageAssets: inputs,
    model: { id: modelId, name: modelId },
    configVersion: 'v1',
  } as unknown as GenerationSnapshot;
}

/** Two settled rows an hour apart; noon UTC is 20:00 in Asia/Shanghai. */
function seed(app: Fixture): void {
  const common = { actorKind: 'privileged', actorId: 'a', actorName: 'a', configVersion: 'v1', error: null };
  app.store.orm
    .insert(imageGenerations)
    .values([
      {
        ...common,
        id: 'gen-admin',
        status: 'succeeded',
        source: 'admin',
        snapshot: snapshot('换装图鉴', 'model-a', [{ id: PORTRAIT, name: 'tcdw.png' }]),
        createdAt: '2026-12-01T12:00:00.000Z',
      },
      {
        ...common,
        id: 'gen-agent',
        status: 'failed',
        source: 'agent',
        snapshot: snapshot('雨里的猫', 'model-b', []),
        createdAt: '2026-12-01T13:00:00.000Z',
      },
    ])
    .run();
}

async function list(app: Fixture, query: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.server.handle(
    new Request(`http://admin.test/api/image/generations?${query}`, { headers: { cookie: app.cookie } }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function ids(app: Fixture, query: string): Promise<string[]> {
  const { status, body } = await list(app, query);
  expect(status, JSON.stringify(body)).toBe(200);
  return (body.items as { id: string }[]).map((item) => item.id);
}

test('the list keeps full records by default and serves summaries on request', async () => {
  const app = await fixture();
  seed(app);
  const full = await list(app, '');
  expect(full.body).toMatchObject({ total: 2, limit: 30, offset: 0 });
  expect((full.body.items as Generation[])[0]).toMatchObject({ id: 'gen-agent', attempts: [], outputs: [] });
  expect((full.body.items as Generation[])[0]?.snapshot.finalPrompt).toBe('雨里的猫');

  const summary = await list(app, 'view=summary&source=admin');
  expect(summary.body).toEqual({
    items: [
      {
        id: 'gen-admin',
        status: 'succeeded',
        source: 'admin',
        createdAt: '2026-12-01T12:00:00.000Z',
        modelId: 'model-a',
        authoredPrompt: '换装图鉴',
        authoredPromptTruncated: false,
        inputAssets: [{ id: PORTRAIT, name: 'tcdw.png' }],
        outputAssetIds: [],
      },
    ],
    total: 1,
    limit: 30,
    offset: 0,
  });
});

test('every filter narrows the list and an empty one is ignored', async () => {
  const app = await fixture();
  seed(app);
  expect(await ids(app, 'q=tcdw')).toEqual(['gen-admin']);
  expect(await ids(app, 'status=failed')).toEqual(['gen-agent']);
  expect(await ids(app, 'model_id=model-a')).toEqual(['gen-admin']);
  expect(await ids(app, `input_asset_id=${PORTRAIT.toUpperCase()}`)).toEqual(['gen-admin']);
  expect(await ids(app, 'q=&status=&source=&model_id=&input_asset_id=&from=&to=&view=')).toEqual([
    'gen-agent',
    'gen-admin',
  ]);
});

test('bare timestamps read in the global timezone', async () => {
  const app = await fixture((config) => {
    config.timezone = 'Asia/Shanghai';
  });
  seed(app);
  expect(await ids(app, 'from=2026-12-01T20:30')).toEqual(['gen-agent']);
  expect(await ids(app, 'to=2026-12-01T20:30')).toEqual(['gen-admin']);
  expect(await ids(app, 'from=2026-12-01T12:00Z&to=2026-12-01T13:00Z')).toEqual(['gen-admin']);
});

test('an invalid filter is a 400 that names the parameter', async () => {
  const app = await fixture();
  const cases: readonly [query: string, code: string, mentions: string][] = [
    ['status=success', 'invalid_query', 'status'],
    ['view=compact', 'invalid_query', 'view'],
    ['input_asset_id=tcdw.png', 'invalid_query', 'input_asset_id'],
    ['modelId=model-a', 'invalid_query', 'modelId'],
    ['from=yesterday', 'invalid_from', 'yesterday'],
    ['to=2026-02-30T00:00Z', 'invalid_to', '2026-02-30'],
    ['from=2026-12-02T00:00Z&to=2026-12-01T00:00Z', 'invalid_time_range', 'from'],
  ];
  for (const [query, code, mentions] of cases) {
    const { status, body } = await list(app, query);
    expect({ query, status, error: body.error }).toEqual({ query, status: 400, error: code });
    expect(body.message, query).toContain(mentions);
  }
});
