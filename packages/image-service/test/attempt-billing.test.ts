import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { ImageCoreOptions } from '../src/core.ts';
import { finished, submit } from './execution-helpers.ts';
import { createTestCore, fakeProvider, publishDefaultConfig } from './helpers.ts';

/**
 * A provider that answered has billed the call even when its answer is
 * unusable: the failed attempt keeps the reported usage and request id, and
 * the host's settled hook sees them, so the charge reaches the host ledger.
 */

function answering(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return fakeProvider({
    respond: async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json', ...headers },
      }),
  });
}

async function settledAttempt(provider: ReturnType<typeof fakeProvider>, key: string) {
  const settled: unknown[] = [];
  const run: Awaited<ReturnType<typeof createTestCore>> = await createTestCore({
    providerFetch: provider.fetchImpl,
    attemptSettled: (id) => {
      const row = run.client.prepare('SELECT usage FROM image_generation_attempts WHERE id = ?').get(id) as {
        usage: string | null;
      };
      settled.push(row.usage === null ? null : JSON.parse(row.usage));
    },
  });
  try {
    publishDefaultConfig(run.config);
    const generation = await finished(run, await submit(run, { authoredPrompt: '计费' }, key));
    assert.equal(generation.status, 'failed');
    assert.equal(generation.attempts.length, 1);
    return { attempt: generation.attempts[0], settled, outputs: generation.outputs.length };
  } finally {
    await run.cleanup();
  }
}

test('an answer whose image cannot be stored keeps the usage and request id it reported', async () => {
  const provider = answering(
    {
      data: [{ b64_json: Buffer.from('not an image at all').toString('base64') }],
      usage: { total_tokens: 42, cost: 0.04 },
    },
    { 'x-request-id': 'req-broken' },
  );
  const { attempt, settled, outputs } = await settledAttempt(provider, 'unstorable');
  assert.equal(attempt?.status, 'failed');
  assert.equal(attempt?.error?.code, 'output_format_rejected');
  assert.equal(attempt?.providerRequestId, 'req-broken');
  assert.deepEqual(attempt?.usage, { total_tokens: 42, cost: 0.04 });
  assert.equal(outputs, 0);
  assert.deepEqual(settled, [{ total_tokens: 42, cost: 0.04 }]);
});

test('an answer without image data keeps the usage and request id it reported', async () => {
  const provider = answering({ id: 'gen-body-id', data: [], usage: { cost: 0.03, total_tokens: 7 } });
  const { attempt, settled } = await settledAttempt(provider, 'imageless');
  assert.equal(attempt?.status, 'failed');
  assert.equal(attempt?.error?.code, 'provider_protocol_error');
  assert.equal(attempt?.providerRequestId, 'gen-body-id');
  assert.deepEqual(attempt?.usage, { cost: 0.03, total_tokens: 7 });
  assert.deepEqual(settled, [{ cost: 0.03, total_tokens: 7 }]);
});

test('the settled hook must be synchronous, because its transaction commits when it returns', () => {
  const synchronous: ImageCoreOptions['attemptSettled'] = () => {};
  // @ts-expect-error An async hook would write after the attempt's transaction had committed.
  const asynchronous: ImageCoreOptions['attemptSettled'] = async () => await Promise.resolve();
  assert.equal(typeof synchronous, 'function');
  assert.equal(typeof asynchronous, 'function');
});
