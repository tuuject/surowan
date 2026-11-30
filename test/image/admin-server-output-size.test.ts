import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { type Fixture, fixture, installAdminServerHooks } from './admin-server-fixtures.ts';

// ---------------------------------------------------------------------------
// The output-size (分辨率) intent through the real Admin API: the model's
// `sizeControl` decides whether a tier travels as the normalized `resolution`
// or as explicit `size` pixels, and an unsupported tier is refused before any
// paid call or generation row exists.
// ---------------------------------------------------------------------------

installAdminServerHooks();

interface SizeFixtureModels {
  readonly pixelModel: Record<string, unknown>;
  readonly resolutionModel: Record<string, unknown>;
  readonly legacyModel: Record<string, unknown>;
}

/** Models shaped like the real catalog samples for both size controls plus a legacy one. */
const sizeFixtureModels: SizeFixtureModels = {
  pixelModel: {
    id: 'pixel-image',
    name: 'Pixel Image',
    provider: 'openrouter',
    upstreamModel: 'sourceful/riverflow-v2.6-pro',
    credentialRef: 'openrouter',
    providerTag: 'riverflow',
    capabilities: {
      imageInput: false,
      maxInputImages: 0,
      maxOutputs: 2,
      aspectRatios: ['auto', '16:9'],
      resolutionClasses: ['auto'],
      sizeControl: 'pixels',
      outputSizes: ['auto', '1K', '2K', '4K'],
    },
  },
  resolutionModel: {
    id: 'resolution-image',
    name: 'Resolution Image',
    provider: 'openrouter',
    upstreamModel: 'google/gemini-3-pro-image',
    credentialRef: 'openrouter',
    providerTag: 'google-ai-studio',
    capabilities: {
      imageInput: false,
      maxInputImages: 0,
      maxOutputs: 2,
      aspectRatios: ['auto', '16:9'],
      resolutionClasses: ['auto'],
      sizeControl: 'resolution',
      outputSizes: ['auto', '1K', '2K', '4K'],
    },
  },
  // A section written before this feature existed: no sizeControl, no outputSizes.
  legacyModel: {
    id: 'legacy-image',
    name: 'Legacy Image',
    provider: 'openrouter',
    upstreamModel: 'openai/gpt-image-2',
    credentialRef: 'openrouter',
    providerTag: 'openai',
    capabilities: {
      imageInput: false,
      maxInputImages: 0,
      maxOutputs: 1,
      aspectRatios: ['auto', '16:9'],
      resolutionClasses: ['auto'],
    },
  },
};

async function generationDetail(app: Fixture, id: string): Promise<{ status: string; snapshot: unknown }> {
  const res = await app.server.handle(
    new Request(`http://admin.test/api/image/generations/${id}`, { headers: { cookie: app.cookie } }),
  );
  return (await res.json()) as { status: string; snapshot: unknown };
}

/** The worker settles asynchronously; the audit endpoint is the truth for it. */
async function settledGeneration(app: Fixture, id: string): Promise<{ status: string; snapshot: unknown }> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const detail = await generationDetail(app, id);
    if (detail.status !== 'queued' && detail.status !== 'running') {
      return detail;
    }
    if (Date.now() > deadline) {
      throw new Error(`generation ${id} did not settle`);
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

async function generationTotal(app: Fixture): Promise<number> {
  const res = await app.server.handle(
    new Request('http://admin.test/api/image/generations', { headers: { cookie: app.cookie } }),
  );
  return ((await res.json()) as { total: number }).total;
}

test('output_size follows the model size control and unsupported sizes never reach the provider', async () => {
  const calls: Record<string, unknown>[] = [];
  const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    .png()
    .toBuffer();
  const app = await fixture(undefined, {
    providerFetch: async (_input, init) => {
      calls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return Response.json({
        created: 0,
        data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }],
        usage: { total_tokens: 1 },
      });
    },
  });
  const models = [sizeFixtureModels.pixelModel, sizeFixtureModels.resolutionModel, sizeFixtureModels.legacyModel];
  const enabled = await app.server.handle(
    new Request('http://admin.test/api/image/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: app.cookie, 'if-match': await app.revision() },
      body: JSON.stringify({ enabled: true, credentials: { openrouter: 'sk-or-size' }, models }),
    }),
  );
  expect(enabled.status).toBe(200);
  // The config schema and writer keep the new capability fields verbatim.
  const file = await readFile(app.configPath, 'utf8');
  expect(file).toContain('"sizeControl": "pixels"');
  expect(file).not.toContain('sk-or-size');
  expect((await loadConfig(app.configPath)).fileConfig.image?.models).toEqual(models);

  // The SPA reads these fields from the status endpoint.
  const status = await app.server.handle(
    new Request('http://admin.test/api/image/status', { headers: { cookie: app.cookie } }),
  );
  const listed = ((await status.json()) as { models: { id: string; capabilities: Record<string, unknown> }[] }).models;
  expect(listed.find((model) => model.id === 'pixel-image')?.capabilities).toMatchObject({
    sizeControl: 'pixels',
    outputSizes: ['auto', '1K', '2K', '4K'],
  });
  expect(listed.find((model) => model.id === 'legacy-image')?.capabilities).not.toHaveProperty('sizeControl');

  const submit = async (body: Record<string, unknown>) => {
    const res = await app.server.handle(
      new Request('http://admin.test/api/image/generations', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: app.cookie },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  // pixels: explicit size is authoritative, so no aspect_ratio travels with it.
  const pixelSubmission = await submit({
    prompt: 'a lighthouse',
    model_id: 'pixel-image',
    aspect_ratio: '16:9',
    output_size: '2K',
    idempotency_key: 'pixels-2k',
  });
  expect(pixelSubmission.status).toBe(201);
  const pixelId = (pixelSubmission.body.generation as { id: string }).id;
  expect((await settledGeneration(app, pixelId)).status).toBe('succeeded');
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ model: 'sourceful/riverflow-v2.6-pro', size: '2736x1536' });
  expect(calls[0]?.aspect_ratio).toBeUndefined();
  expect(calls[0]?.resolution).toBeUndefined();
  // The authored intent is frozen into the persisted snapshot.
  const pixelSnapshot = (await generationDetail(app, pixelId)).snapshot as {
    authored: { outputSize: string };
  };
  expect(pixelSnapshot.authored.outputSize).toBe('2K');

  // resolution: the normalized tier rides alongside aspect_ratio.
  const resolutionSubmission = await submit({
    prompt: 'a lighthouse',
    model_id: 'resolution-image',
    aspect_ratio: '16:9',
    output_size: '2K',
    idempotency_key: 'resolution-2k',
  });
  expect(resolutionSubmission.status).toBe(201);
  const resolutionId = (resolutionSubmission.body.generation as { id: string }).id;
  expect((await settledGeneration(app, resolutionId)).status).toBe('succeeded');
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({ model: 'google/gemini-3-pro-image', resolution: '2K', aspect_ratio: '16:9' });
  expect(calls[1]?.size).toBeUndefined();

  // Unsupported tier: 400 before anything is created or billed.
  const total = await generationTotal(app);
  const unsupported = await submit({
    prompt: 'a lighthouse',
    model_id: 'resolution-image',
    output_size: '512',
    idempotency_key: 'unsupported-size',
  });
  expect(unsupported.status).toBe(400);
  expect(unsupported.body).toMatchObject({
    error: 'unsupported_capability',
    message: '模型不支持分辨率 512',
  });
  expect(calls).toHaveLength(2);
  expect(await generationTotal(app)).toBe(total);

  // A legacy model keeps today's body (auto means no size key at all).
  const legacySubmission = await submit({
    prompt: 'a lighthouse',
    model_id: 'legacy-image',
    aspect_ratio: '16:9',
    idempotency_key: 'legacy-auto',
  });
  expect(legacySubmission.status).toBe(201);
  const legacyId = (legacySubmission.body.generation as { id: string }).id;
  expect((await settledGeneration(app, legacyId)).status).toBe('succeeded');
  expect(calls).toHaveLength(3);
  expect(calls[2]).toMatchObject({ model: 'openai/gpt-image-2', aspect_ratio: '16:9' });
  expect(calls[2]?.size).toBeUndefined();
  expect(calls[2]?.resolution).toBeUndefined();
  const legacySnapshot = (await generationDetail(app, legacyId)).snapshot as { authored: { outputSize: string } };
  expect(legacySnapshot.authored.outputSize).toBe('auto');

  // ...and an explicit size on it is a capability error, not a silent request.
  const legacyRejected = await submit({
    prompt: 'a lighthouse',
    model_id: 'legacy-image',
    output_size: '2K',
    idempotency_key: 'legacy-explicit',
  });
  expect(legacyRejected.status).toBe(400);
  expect(legacyRejected.body).toMatchObject({ error: 'unsupported_capability' });
  expect(calls).toHaveLength(3);
});
