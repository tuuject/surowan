/**
 * Request validation and credential gates of `POST /api/mouthpiece/drafts`.
 *
 * Ways it can fail:
 *  - a body without an intent, with a blank one, an oversized field, an extra
 *    field, or one that is not a JSON object reaches the model;
 *  - the body limit is smaller than the largest legal request once JSON
 *    escaping spends six bytes per character, or is not enforced at all;
 *  - an anonymous caller, a key without `execute_paid_operations` or a
 *    cross-origin page starts a billed call;
 *  - a refused request still leaves an audit row behind.
 */
import { expect, test } from 'vitest';
import { modelCalls } from '../../src/store/schema/index.ts';
import { DRAFTS_PATH, jsonPost, mouthpieceFixture, readJson, request } from './fixtures.ts';

const INTENT = 'Tell them I will come by on Saturday.';
const MAX_INTENT = 4_000;
const MAX_MATERIAL = 32_000;

test('rejects malformed bodies before any model call or audit row', async () => {
  const fixture = await mouthpieceFixture();
  for (const [label, body] of [
    ['missing intent', {}],
    ['only material', { material: 'thread' }],
    ['empty intent', { intent: '' }],
    ['blank intent', { intent: ' \n\t  ' }],
    ['non-string intent', { intent: 42 }],
    ['null material', { intent: INTENT, material: null }],
    ['oversized intent', { intent: 'a'.repeat(MAX_INTENT + 1) }],
    // Whitespace does not buy extra room: the limit is on the trimmed text.
    ['oversized trimmed intent', { intent: ` ${'a'.repeat(MAX_INTENT + 1)} ` }],
    ['oversized material', { intent: INTENT, material: 'b'.repeat(MAX_MATERIAL + 1) }],
    ['extra field', { intent: INTENT, chat_id: '1' }],
    ['model override', { intent: INTENT, provider: 'vision', model: 'vision-model' }],
    ['system prompt override', { intent: INTENT, system_prompt: 'You are someone else.' }],
    ['array body', [{ intent: INTENT }]],
  ] as const) {
    const response = await fixture.draft(body);
    expect(response.status, label).toBe(400);
    expect(await readJson(response), label).toMatchObject({ error: 'invalid_body' });
  }
  for (const [label, raw] of [
    ['not JSON', 'intent=hello'],
    ['JSON string', '"hello"'],
    ['empty body', ''],
  ] as const) {
    const response = await fixture.draft(raw);
    expect(response.status, label).toBe(400);
    expect(await readJson(response), label).toMatchObject({ error: 'invalid_body' });
  }
  expect(fixture.faux.state.callCount).toBe(0);
  expect(fixture.store.orm.select().from(modelCalls).all()).toHaveLength(0);
});

test('accepts the largest legal request even when every character is JSON-escaped, and bounds the body', async () => {
  const fixture = await mouthpieceFixture();
  // U+0001 has no short escape: JSON spends six bytes on each one.
  const intent = `${'\u0001'.repeat(MAX_INTENT - 1)}x`;
  const material = '\u0001'.repeat(MAX_MATERIAL);
  const worst = JSON.stringify({ intent, material });
  expect(Buffer.byteLength(worst)).toBeGreaterThan((MAX_INTENT + MAX_MATERIAL - 1) * 6);
  fixture.reply('ok then');
  const accepted = await fixture.draft(worst);
  expect(accepted.status).toBe(200);
  expect(fixture.seen).toHaveLength(1);

  // The boundary itself is inclusive, and whitespace around a full-length intent is trimmed off first.
  fixture.reply('ok then');
  expect(
    (await fixture.draft({ intent: `  ${'a'.repeat(MAX_INTENT)}  `, material: 'b'.repeat(MAX_MATERIAL) })).status,
  ).toBe(200);

  const oversized = await fixture.draft(JSON.stringify({ intent: INTENT, padding: 'x'.repeat(400_000) }));
  expect(oversized.status).toBe(413);
  expect(await readJson(oversized)).toMatchObject({ error: 'body_too_large' });
  expect(fixture.faux.state.callCount).toBe(2);
});

test('only a session or a paid-capable credential from the panel origin may draft', async () => {
  const fixture = await mouthpieceFixture();
  const { server, cookie } = fixture;
  const body = { intent: INTENT };

  const anonymous = await server.handle(request(DRAFTS_PATH, jsonPost(body)));
  expect(anonymous.status).toBe(401);
  const badKey = await server.handle(request(DRAFTS_PATH, jsonPost(body, { authorization: 'Bearer pwk_not-a-key' })));
  expect(badKey.status).toBe(401);

  for (const mode of ['read', 'read_write'] as const) {
    const key = await fixture.apiKey(mode);
    const response = await server.handle(request(DRAFTS_PATH, jsonPost(body, { authorization: `Bearer ${key}` })));
    expect(response.status, mode).toBe(403);
    const refusal = await readJson(response);
    expect(refusal, mode).toMatchObject({ error: 'forbidden' });
    expect(refusal.message, mode).toContain('paid');
  }

  // A cross-origin page is refused for the session and for a capable key alike.
  const paidKey = await fixture.apiKey('read_paid');
  for (const headers of [{ cookie }, { authorization: `Bearer ${paidKey}` }]) {
    const crossOrigin = await server.handle(
      request(DRAFTS_PATH, jsonPost(body, { ...headers, origin: 'https://evil.example' })),
    );
    expect(crossOrigin.status).toBe(403);
    expect(await readJson(crossOrigin)).toMatchObject({ error: 'bad_origin' });
    const malformed = await server.handle(request(DRAFTS_PATH, jsonPost(body, { ...headers, origin: 'not a url' })));
    expect(malformed.status).toBe(400);
  }

  // Reads and other methods do not exist on this route.
  expect((await server.handle(request(DRAFTS_PATH, { headers: { cookie } }))).status).toBe(405);
  expect((await server.handle(request(DRAFTS_PATH, { ...jsonPost(body, { cookie }), method: 'PUT' }))).status).toBe(
    405,
  );
  expect((await server.handle(request(DRAFTS_PATH, { headers: { authorization: `Bearer ${paidKey}` } }))).status).toBe(
    403,
  );
  expect(
    (await server.handle(request('/api/mouthpiece/unknown', jsonPost(body, { authorization: `Bearer ${paidKey}` }))))
      .status,
  ).toBe(403);

  // Nothing above reached the model or the audit.
  expect(fixture.faux.state.callCount).toBe(0);
  expect(fixture.store.orm.select().from(modelCalls).all()).toHaveLength(0);

  // The same request succeeds for the session, a paid key, a full key and a same-origin page.
  const allKey = await fixture.apiKey('all');
  for (const headers of [
    { cookie },
    { cookie, origin: 'http://127.0.0.1:8899' },
    { authorization: `Bearer ${paidKey}` },
    { authorization: `Bearer ${allKey}` },
  ]) {
    fixture.reply('See you Saturday.');
    const response = await server.handle(request(DRAFTS_PATH, jsonPost(body, headers)));
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({ draft: 'See you Saturday.' });
  }
  expect(
    fixture.store.orm
      .select()
      .from(modelCalls)
      .all()
      .map((row) => `${row.role}:${row.state}`),
  ).toEqual(Array.from({ length: 4 }, () => 'mouthpiece:success'));
});
