import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'vitest';
import { maxUploadImageBytes } from '../src/contracts.ts';
import { finished, submit } from './execution-helpers.ts';
import { createTestCore, fakeProvider, noisePng, publishDefaultConfig } from './helpers.ts';

const MIB = 1024 * 1024;

test('a provider output over 20 MiB is stored byte for byte and its cost stays in the audit', async () => {
  // The provider has already been paid when its answer arrives: throwing the
  // picture away would lose both the picture and the usage record.
  const bytes = await noisePng(3000, 2400);
  assert.ok(bytes.length > 20 * MIB, 'the fixture must exceed the old output cap');
  const provider = fakeProvider({ image: async () => bytes });
  const run = await createTestCore({ providerFetch: provider.fetchImpl });
  try {
    publishDefaultConfig(run.config);
    const id = await submit(run, { authoredPrompt: '很大的输出' }, 'oversize-output');
    const generation = await finished(run, id);

    assert.equal(generation.status, 'succeeded');
    const attempt = generation.attempts[0];
    assert.equal(attempt?.status, 'succeeded');
    assert.equal(attempt?.error, null);
    assert.match(String(attempt?.providerRequestId), /^req-1$/);
    assert.deepEqual(attempt?.usage, { total_tokens: 42, cost: 0.01 });

    const output = generation.outputs[0];
    assert.ok(output !== undefined);
    assert.equal(output.bytes, bytes.length);
    assert.equal(output.width, 3000);
    assert.equal(output.height, 2400);
    const content = run.core.images.readContent(output.id);
    assert.ok(content.bytes.equals(bytes), 'the stored original is exactly what the provider returned');
    assert.equal(readdirSync(run.storeDir).length, 1);
  } finally {
    await run.cleanup();
  }
});

test('an upload over 20 MiB is still refused as payload_too_large', async () => {
  const run = await createTestCore({ providerFetch: async () => new Response('{}', { status: 500 }) });
  try {
    const oversized = await noisePng(3000, 2400);
    assert.ok(oversized.length > maxUploadImageBytes);
    await assert.rejects(
      run.core.images.create({
        name: '超限上传',
        base64: oversized.toString('base64'),
        mime: 'image/png',
        description: '',
        category: '',
        source: 'upload',
      }),
      (error: { code?: string }) => error.code === 'payload_too_large',
    );
    assert.equal(readdirSync(run.storeDir).length, 0, 'a refused upload leaves no file behind');
    assert.equal(maxUploadImageBytes, 20 * MIB);
  } finally {
    await run.cleanup();
  }
});
