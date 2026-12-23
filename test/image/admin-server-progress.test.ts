import sharp from 'sharp';
import { expect, test } from 'vitest';
import { type Fixture, fixture, installAdminServerHooks } from './admin-server-fixtures.ts';

// ---------------------------------------------------------------------------
// The generate page shows a batch's images one by one by re-reading the
// generation while it runs. That only works if every read reports what has
// settled so far, not just the final record.
// ---------------------------------------------------------------------------

installAdminServerHooks();

interface Progress {
  readonly status: string;
  readonly outputs: readonly { readonly id: string }[];
  readonly attempts: readonly { readonly itemIndex: number; readonly status: string }[];
}

async function read(app: Fixture, id: string): Promise<Progress> {
  const res = await app.server.handle(
    new Request(`http://admin.test/api/image/generations/${id}`, { headers: { cookie: app.cookie } }),
  );
  return (await res.json()) as Progress;
}

test('a running batch reports each image as it settles, one upstream call per image', async () => {
  const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    .png()
    .toBuffer();
  const bodies: { readonly n: number }[] = [];
  const answers: (() => void)[] = [];
  const app = await fixture(undefined, {
    providerFetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)) as { n: number });
      await new Promise<void>((resolve) => {
        answers.push(resolve);
      });
      return Response.json({ data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }] });
    },
  });
  const model = {
    id: 'one-per-call',
    name: 'One Per Call',
    provider: 'openrouter',
    upstreamModel: 'google/gemini-3-pro-image',
    credentialRef: 'openrouter',
    providerTag: 'google-ai-studio',
    capabilities: {
      imageInput: false,
      maxInputImages: 0,
      maxOutputs: 10,
      aspectRatios: ['auto'],
      resolutionClasses: ['auto'],
    },
  };
  const enabled = await app.server.handle(
    new Request('http://admin.test/api/image/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: app.cookie, 'if-match': await app.revision() },
      body: JSON.stringify({ enabled: true, credentials: { openrouter: 'sk-or-progress' }, models: [model] }),
    }),
  );
  expect(enabled.status).toBe(200);

  const submitted = await app.server.handle(
    new Request('http://admin.test/api/image/generations', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: app.cookie },
      body: JSON.stringify({ prompt: 'a cat', model_id: model.id, output_count: 3, idempotency_key: 'progress' }),
    }),
  );
  expect(submitted.status).toBe(201);
  const { id } = ((await submitted.json()) as { generation: { id: string } }).generation;

  for (let done = 0; done < 3; done += 1) {
    await expect.poll(() => answers.length, { timeout: 10_000 }).toBe(done + 1);
    const progress = await read(app, id);
    expect(progress.status).toBe('running');
    expect(progress.outputs).toHaveLength(done);
    expect(progress.attempts.map((attempt) => attempt.status)).toEqual([
      ...Array.from({ length: done }, () => 'succeeded'),
      'running',
    ]);
    answers[done]?.();
  }
  await expect.poll(async () => (await read(app, id)).status, { timeout: 10_000 }).toBe('succeeded');
  expect((await read(app, id)).outputs).toHaveLength(3);
  expect(bodies.map((body) => body.n)).toEqual([1, 1, 1]);
});
