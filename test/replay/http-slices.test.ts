import { fauxAssistantMessage, fauxToolCall, withoutInitialSystemMessage } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { hostSends, invocationMessages, messages } from '../../src/store/schema/index.ts';
import {
  adminGet,
  adminPost,
  cleanupFixtures,
  expectSessionActivityOnly,
  fixture,
  productionTables,
  setupAdminSession,
} from './http-fixtures.ts';

/**
 * Scene slicing over real HTTP: the window injected into the replay, the
 * strict `before_send_id` selection contract, and the paid-call gate.
 */

afterEach(cleanupFixtures);

test('a bot-sliced replay injects its window immediately and validates selection before model work', async () => {
  const f = await fixture();
  const admin = await setupAdminSession(f.store, f.baseUrl);
  const send = f.store.orm.select().from(hostSends).get()!;
  f.store.orm.update(messages).set({ sentByBot: true }).where(eq(messages.id, f.seed.messageIds[0]!)).run();
  const frozen = f.store.orm
    .select()
    .from(invocationMessages)
    .where(eq(invocationMessages.invocationId, f.seed.invocationA))
    .get()!;
  const snapshot = JSON.parse(frozen.snapshotJson) as Record<string, unknown>;
  f.store.orm
    .update(invocationMessages)
    .set({
      snapshotJson: JSON.stringify({
        ...snapshot,
        reply_to_message_id: '900',
        reply_snapshot: { sender: 'Bot', content: 'old answer outside window' },
      }),
    })
    .where(eq(invocationMessages.invocationId, f.seed.invocationA))
    .run();
  const before = productionTables(f.rows());
  const selection = `before_send_id=${send.id.toString()}`;
  const preflight = await adminGet(f.baseUrl, admin.key, `/api/invocations/4001/replay-preflight?${selection}`);
  expect(preflight.status, preflight.text).toBe(200);
  expect(preflight.body).toMatchObject({
    available: true,
    scene: {
      cutoff_at: send.createdAt,
      message_count: 1,
      history_count: 0,
      slice: { before_send_id: send.id.toString(), before_message_id: '902', after_bot_message_id: '900' },
    },
  });
  expect(f.faux.state.callCount).toBe(0);
  f.faux.setResponses([
    (context) => {
      expect(withoutInitialSystemMessage(context.messages)).toHaveLength(1);
      const text = JSON.stringify(context.messages);
      expect(text).toContain('plain text message with a reply');
      for (const excluded of [
        'old answer outside window',
        'first caption',
        're:900',
        'Hello from the seeded invocation',
        'private reasoning',
      ]) {
        expect(text).not.toContain(excluded);
      }
      return fauxAssistantMessage(
        [fauxToolCall('send', { text: 'synthetic slice answer', reply_to_message_id: '901' })],
        { stopReason: 'toolUse' },
      );
    },
    fauxAssistantMessage('private finish'),
  ]);
  const replay = await adminPost(f.baseUrl, admin.key, '/api/invocations/4001/replay', {
    before_send_id: send.id.toString(),
  });
  expect(replay.status, replay.text).toBe(200);
  expect(replay.body).toMatchObject({
    error: null,
    send_count: 1,
    overrides: { global_prompt: false, group_prompt: false },
    scene: {
      message_count: 1,
      history_count: 0,
      slice: { before_send_id: send.id.toString() },
    },
  });
  expect(f.faux.state.callCount).toBe(2);
  for (const params of [
    'before_send_id=0',
    'before_send_id=9223372036854775808',
    'before_send_id=1&before_send_id=2',
    'unknown=1',
  ]) {
    const invalid = await fetch(`${f.baseUrl}/api/invocations/4001/replay-preflight?${params}`, {
      headers: { authorization: `Bearer ${admin.key}` },
    });
    expect(invalid.status).toBe(400);
  }
  for (const input of [
    { before_send_id: 1 },
    { before_send_id: '0' },
    { before_send_id: '9223372036854775808' },
    { before_send_id: send.id.toString(), extra: true },
  ]) {
    const invalid = await fetch(`${f.baseUrl}/api/invocations/4001/replay`, {
      method: 'POST',
      headers: { authorization: `Bearer ${admin.key}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect(invalid.status).toBe(400);
  }
  const invalidTarget = await fetch(`${f.baseUrl}/api/invocations/4001/replay`, {
    method: 'POST',
    headers: { authorization: `Bearer ${admin.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ before_send_id: '999999' }),
  });
  expect(invalidTarget.status).toBe(409);
  expect(await invalidTarget.json()).toMatchObject({ error: 'replay_slice_target_invalid' });
  const sessionReplay = await fetch(`${f.baseUrl}/api/invocations/4001/replay`, {
    method: 'POST',
    headers: { cookie: admin.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ before_send_id: send.id.toString() }),
  });
  expect(sessionReplay.status).toBe(405);
  expect(await sessionReplay.json()).toMatchObject({ error: 'method_not_allowed' });
  expect(f.faux.state.callCount).toBe(2);
  expectSessionActivityOnly(before, productionTables(f.rows()));
}, 120_000);
