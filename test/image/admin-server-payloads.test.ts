import sharp from 'sharp';
import { expect, test } from 'vitest';
import { imageGenerationAttempts } from '../../src/store/schema/index.ts';
import { IMAGE_RESPONSE_TEXT_LIMIT } from '../../src/image/payload-audit.ts';
import { type Fixture, fixture, installAdminServerHooks } from './admin-server-fixtures.ts';

// ---------------------------------------------------------------------------
// Image generation debug payloads through the real Admin API: the Developer
// page's `record_model_payloads` switch also records each attempt's raw
// provider exchange. Inline image bytes become digests in both directions,
// credentials never reach the stored text, only the detail endpoint carries
// the payloads, turning the switch off stops snapshots of a call in flight,
// and the Developer page's clear empties them.
// ---------------------------------------------------------------------------

installAdminServerHooks();

const CREDENTIAL = 'sk-or-payload-secret-0123456789';

const model = {
  id: 'debug-image',
  name: 'Debug Image',
  provider: 'openrouter',
  upstreamModel: 'openai/gpt-image-1',
  credentialRef: 'openrouter',
  providerTag: 'openai',
  capabilities: {
    imageInput: true,
    maxInputImages: 1,
    maxOutputs: 1,
    aspectRatios: ['auto'],
    resolutionClasses: ['auto'],
  },
};

type ProviderStep = (body: Record<string, unknown>) => Promise<Response>;

interface AttemptView {
  readonly id: string;
  readonly status: string;
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly requestJson: string | null;
  readonly responseJson: string | null;
}

interface GenerationView {
  readonly status: string;
  readonly attempts: readonly AttemptView[];
}

async function api(app: Fixture, path: string, init: RequestInit = {}): Promise<Response> {
  return await app.server.handle(
    new Request(`http://admin.test/api${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', cookie: app.cookie, ...init.headers },
    }),
  );
}

async function setRecording(app: Fixture, enabled: boolean): Promise<void> {
  const view = (await (await api(app, '/developer')).json()) as { revision: string };
  const res = await api(app, '/developer', {
    method: 'PUT',
    headers: { 'if-match': view.revision },
    body: JSON.stringify({ record_model_payloads: enabled }),
  });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { active_record_model_payloads: boolean }).active_record_model_payloads).toBe(enabled);
}

/** Submits one generation and waits for the worker to settle it; the detail endpoint is the truth. */
async function generate(app: Fixture, prompt: string, key: string): Promise<GenerationView> {
  const submitted = await api(app, '/image/generations', {
    method: 'POST',
    body: JSON.stringify({ prompt, model_id: model.id, output_count: 1, idempotency_key: key }),
  });
  expect(submitted.status).toBe(201);
  const { generation } = (await submitted.json()) as { generation: { id: string } };
  const deadline = Date.now() + 15_000;
  for (;;) {
    const detail = (await (await api(app, `/image/generations/${generation.id}`)).json()) as GenerationView;
    if (detail.status !== 'queued' && detail.status !== 'running') {
      return detail;
    }
    if (Date.now() > deadline) {
      throw new Error(`generation ${generation.id} did not settle`);
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

function only(generation: GenerationView): AttemptView {
  expect(generation.attempts).toHaveLength(1);
  return generation.attempts[0]!;
}

test('record_model_payloads snapshots image provider exchanges without image bytes or credentials', async () => {
  const reference = await sharp({ create: { width: 3, height: 2, channels: 3, background: { r: 9, g: 8, b: 7 } } })
    .png()
    .toBuffer();
  const output = await sharp({ create: { width: 4, height: 3, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    .png()
    .toBuffer();
  const proxyPage = `<html><body>${'Bad gateway. '.repeat(6000)}</body></html>`;
  const success: ProviderStep = async () =>
    Response.json({
      id: 'gen-upstream-1',
      data: [{ b64_json: output.toString('base64'), media_type: 'image/png' }],
      usage: { total_tokens: 7 },
    });
  const steps: ProviderStep[] = [];
  const sentBodies: Record<string, unknown>[] = [];
  const app = await fixture(undefined, {
    providerFetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sentBodies.push(body);
      const step = steps.shift();
      if (step === undefined) {
        throw new Error('unexpected provider call');
      }
      return await step(body);
    },
  });

  const enabled = await api(app, '/image/config', {
    method: 'PUT',
    headers: { 'if-match': await app.revision() },
    body: JSON.stringify({ enabled: true, credentials: { openrouter: CREDENTIAL }, models: [model] }),
  });
  expect(enabled.status).toBe(200);
  const uploaded = await api(app, '/image/images', {
    method: 'POST',
    body: JSON.stringify({ name: 'reference', base64: reference.toString('base64'), mime: 'image/png' }),
  });
  expect(uploaded.status).toBe(201);
  const referenceId = ((await uploaded.json()) as { id: string }).id;
  const prompt = `A lighthouse at dusk {{image:${referenceId}}}`;

  // Off by default: a call runs normally and leaves no snapshot.
  steps.push(success);
  const quiet = only(await generate(app, prompt, 'quiet'));
  expect(quiet).toMatchObject({ status: 'succeeded', requestJson: null, responseJson: null });

  await setRecording(app, true);

  // A vendor 400 whose body echoes the credential.
  steps.push(async () =>
    Response.json({ error: { code: 400, message: `aspect_ratio unsupported for key ${CREDENTIAL}` } }, { status: 400 }),
  );
  const rejected = only(await generate(app, prompt, 'rejected'));
  // The stored error stays our own text; the vendor's words live only in the snapshot.
  expect(rejected.status).toBe('failed');
  expect(rejected.error).toEqual({ code: 'provider_http_error', message: '上游返回 HTTP 400', stage: 'provider' });
  const request = JSON.parse(rejected.requestJson!) as {
    model: string;
    prompt: string;
    provider: unknown;
    input_references: Array<{ image_url: { url: Record<string, unknown> } }>;
  };
  expect(request.model).toBe('openai/gpt-image-1');
  expect(request.prompt).toContain('A lighthouse at dusk');
  expect(request.provider).toEqual({ only: ['openai'], allow_fallbacks: false });
  // The reference image the core sent upstream is a digest, not its bytes.
  const sentReferences = sentBodies.at(-1)!.input_references as Array<{ image_url: { url: string } }>;
  const sentReference = sentReferences[0]!.image_url.url;
  const sentBase64 = sentReference.slice(sentReference.indexOf(',') + 1);
  expect(request.input_references[0]!.image_url.url).toMatchObject({
    __surowan_audit_omission__: 'base64_image',
    mime_type: 'image/png',
    encoded_characters: sentBase64.length,
    decoded_bytes: Buffer.from(sentBase64, 'base64').byteLength,
  });
  expect(rejected.requestJson).not.toContain(sentBase64);
  expect(JSON.parse(rejected.responseJson!)).toEqual({
    status: 400,
    body: { error: { code: 400, message: 'aspect_ratio unsupported for key [redacted]' } },
  });

  // A proxy's HTML error page is kept as bounded text.
  steps.push(async () => new Response(proxyPage, { status: 502, headers: { 'content-type': 'text/html' } }));
  const gateway = only(await generate(app, prompt, 'gateway'));
  expect(gateway.status).toBe('failed');
  expect(JSON.parse(gateway.responseJson!)).toEqual({
    status: 502,
    body_text: proxyPage.slice(0, IMAGE_RESPONSE_TEXT_LIMIT),
    body_text_length: proxyPage.length,
  });

  // A success keeps the response envelope; the returned image is a digest.
  steps.push(success);
  const delivered = only(await generate(app, prompt, 'delivered'));
  expect(delivered.status).toBe('succeeded');
  const response = JSON.parse(delivered.responseJson!) as {
    status: number;
    body: { id: string; usage: unknown; data: Array<{ b64_json: Record<string, unknown>; media_type: string }> };
  };
  expect(response.status).toBe(200);
  expect(response.body.id).toBe('gen-upstream-1');
  expect(response.body.usage).toEqual({ total_tokens: 7 });
  expect(response.body.data[0]).toMatchObject({
    media_type: 'image/png',
    b64_json: { __surowan_audit_omission__: 'base64_image', mime_type: 'image/png', decoded_bytes: output.byteLength },
  });
  expect(delivered.responseJson).not.toContain(output.toString('base64'));

  // Turning recording off mid-call keeps the request already written and
  // stops the response snapshot of that same call.
  steps.push(async () => {
    await setRecording(app, false);
    return await success({});
  });
  const switchedOff = only(await generate(app, prompt, 'switched-off'));
  expect(switchedOff.status).toBe('succeeded');
  expect(switchedOff.requestJson).not.toBeNull();
  expect(switchedOff.responseJson).toBeNull();
  expect(steps).toHaveLength(0);

  // Only the detail carries payloads; the list stays lean.
  const list = await (await api(app, '/image/generations?limit=20')).text();
  expect(list).not.toContain('requestJson');
  expect(list).not.toContain('responseJson');

  // At rest: four request and three response snapshots over five attempts, no image bytes, no credential.
  const stored = app.store.orm.select().from(imageGenerationAttempts).all();
  expect(stored).toHaveLength(5);
  expect(stored.filter((row) => row.requestJson !== null)).toHaveLength(4);
  expect(stored.filter((row) => row.responseJson !== null)).toHaveLength(3);
  const atRest = JSON.stringify(stored);
  expect(atRest).not.toContain(CREDENTIAL);
  expect(atRest).not.toContain(sentBase64);
  expect(atRest).not.toContain(output.toString('base64'));

  // The Developer page's clear empties them and keeps every other attempt field.
  const cleared = await api(app, '/developer/model-payloads', { method: 'DELETE' });
  expect(cleared.status).toBe(200);
  expect(await cleared.json()).toEqual({ cleared_model_calls: 0, cleared_image_attempts: 4 });
  expect(app.store.orm.select().from(imageGenerationAttempts).all()).toEqual(
    stored.map((row) => ({ ...row, requestJson: null, responseJson: null })),
  );
  expect(await (await api(app, '/developer/model-payloads', { method: 'DELETE' })).json()).toEqual({
    cleared_model_calls: 0,
    cleared_image_attempts: 0,
  });
});
