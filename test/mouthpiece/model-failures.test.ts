/**
 * Model-side failures of a mouthpiece draft.
 *
 * Ways it can fail:
 *  - no complete global agent model, or one the running process cannot use,
 *    still starts a call or leaves an audit row;
 *  - a provider error, an abnormal stop reason, a tool call or an empty reply
 *    is returned as a draft, or loses its stable error code;
 *  - an upstream message carrying a secret reaches the response or the audit;
 *  - a timeout, a client disconnect or an Admin shutdown leaves the provider
 *    call running, the audit row `pending`, or the in-flight slot taken.
 */
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { expect, test, vi } from 'vitest';
import { modelCalls } from '../../src/store/schema/index.ts';
import { FIXTURE_SECRET, mouthpieceFixture, readJson } from './fixtures.ts';

const BODY = { intent: 'Tell them I will come by on Saturday.', material: 'Come visit this weekend!' };

function auditRows(fixture: Awaited<ReturnType<typeof mouthpieceFixture>>) {
  return fixture.store.orm
    .select()
    .from(modelCalls)
    .all()
    .map((row) => ({ role: row.role, state: row.state, errorCode: row.errorCode, finished: row.finishedAt !== null }));
}

test('refuses to draft without a usable global agent model, before any call or audit row', async () => {
  const unconfigured = await mouthpieceFixture({
    transform: (config) => {
      delete (config.agent as { provider?: string }).provider;
      delete (config.agent as { model?: string }).model;
      // A complete Chat override does not stand in for the global model.
      config.telegram.chats[0]!.provider = 'agent';
      config.telegram.chats[0]!.model = 'agent-model';
      config.telegram.chats[0]!.thinking_level = 'low';
    },
  });
  const missing = await unconfigured.draft(BODY);
  expect(missing.status).toBe(409);
  expect(await readJson(missing)).toMatchObject({ error: 'agent_unconfigured' });
  expect(unconfigured.faux.state.callCount).toBe(0);
  expect(auditRows(unconfigured)).toEqual([]);

  // Configured, but the running registry has no such model.
  const unregistered = await mouthpieceFixture();
  const getModel = vi.spyOn(unregistered.configStore.current().models, 'getModel').mockReturnValue(undefined);
  try {
    const response = await unregistered.draft(BODY);
    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({ error: 'agent_model_unavailable' });
  } finally {
    getModel.mockRestore();
  }
  expect(unregistered.faux.state.callCount).toBe(0);
  expect(auditRows(unregistered)).toEqual([]);
});

test('maps every abnormal model outcome to a stable error code and a closed audit row', async () => {
  const fixture = await mouthpieceFixture();
  const secretError = `upstream rejected key ${FIXTURE_SECRET}`;
  const cases = [
    [fauxAssistantMessage('', { stopReason: 'error', errorMessage: secretError }), 502, 'mouthpiece_model_error'],
    [fauxAssistantMessage('half a senten', { stopReason: 'length' }), 502, 'mouthpiece_truncated'],
    [
      fauxAssistantMessage(fauxToolCall('send', { text: 'hi' }), { stopReason: 'toolUse' }),
      502,
      'mouthpiece_unfinished',
    ],
    [fauxAssistantMessage(' \n\t ', { stopReason: 'stop' }), 502, 'mouthpiece_empty_output'],
    [fauxAssistantMessage([], { stopReason: 'stop' }), 502, 'mouthpiece_empty_output'],
  ] as const;
  for (const [message, status, code] of cases) {
    fixture.reply(message);
    const response = await fixture.draft(BODY);
    expect(response.status, code).toBe(status);
    const body = await readJson(response);
    expect(body, code).toMatchObject({ error: code });
    expect(typeof body.message, code).toBe('string');
    expect(body.draft, code).toBeUndefined();
    expect(JSON.stringify(body), code).not.toContain(FIXTURE_SECRET);
  }
  // A provider that throws instead of answering.
  const thrown = vi
    .spyOn(fixture.configStore.current().models, 'completeSimple')
    .mockRejectedValueOnce(new Error(`socket hang up for ${FIXTURE_SECRET}`));
  try {
    const response = await fixture.draft(BODY);
    expect(response.status).toBe(502);
    const body = await readJson(response);
    expect(body).toEqual({ error: 'mouthpiece_model_error', message: 'socket hang up for [REDACTED]' });
  } finally {
    thrown.mockRestore();
  }
  // No queued reply at all: the Faux provider reports an error message.
  const exhausted = await fixture.draft(BODY);
  expect(exhausted.status).toBe(502);
  expect(await readJson(exhausted)).toMatchObject({ error: 'mouthpiece_model_error' });

  expect(auditRows(fixture)).toEqual(
    [
      'mouthpiece_model_error',
      'mouthpiece_truncated',
      'mouthpiece_unfinished',
      'mouthpiece_empty_output',
      'mouthpiece_empty_output',
      'mouthpiece_model_error',
      'mouthpiece_model_error',
    ].map((errorCode) => ({ role: 'mouthpiece', state: 'error', errorCode, finished: true })),
  );
  const rows = fixture.store.orm.select().from(modelCalls).all();
  expect(rows[0]!.errorDetail).toBe('upstream rejected key [REDACTED]');
  expect(rows[5]!.errorDetail).toBe('socket hang up for [REDACTED]');
  // A truncated reply was still billed: its usage is kept on the failed row.
  expect(rows[1]!.outputTokens).toBe(BigInt(Math.ceil('half a senten'.length / 4)));
  expect(JSON.stringify(rows, (_key, value) => (typeof value === 'bigint' ? String(value) : value))).not.toContain(
    FIXTURE_SECRET,
  );

  // The route recovers: the next request drafts normally.
  fixture.reply('See you Saturday.');
  expect(await readJson(await fixture.draft(BODY))).toMatchObject({ draft: 'See you Saturday.' });
});

test('a client disconnect aborts the provider call and closes the audit row', async () => {
  const fixture = await mouthpieceFixture();
  const started = Promise.withResolvers<void>();
  const controller = new AbortController();
  let adapterSignal: AbortSignal | undefined;
  const probe = vi
    .spyOn(fixture.configStore.current().models, 'completeSimple')
    .mockImplementationOnce((_model, _context, options) => {
      adapterSignal = options?.signal;
      started.resolve();
      return new Promise(() => {});
    });
  try {
    const pending = fixture.draft(BODY, { signal: controller.signal });
    await started.promise;
    expect(auditRows(fixture)).toEqual([{ role: 'mouthpiece', state: 'pending', errorCode: null, finished: false }]);
    controller.abort(new Error(`client left with ${FIXTURE_SECRET}`));
    const response = await pending;
    expect(response.status).toBe(503);
    expect(await readJson(response)).toEqual({ error: 'mouthpiece_aborted', message: 'client left with [REDACTED]' });
    expect(adapterSignal?.aborted).toBe(true);
    expect(auditRows(fixture)).toEqual([
      { role: 'mouthpiece', state: 'error', errorCode: 'mouthpiece_aborted', finished: true },
    ]);
  } finally {
    probe.mockRestore();
  }
});

test('a draft times out and is audited even if the adapter ignores cancellation', async () => {
  const fixture = await mouthpieceFixture();
  const started = Promise.withResolvers<void>();
  let signal: AbortSignal | undefined;
  let timeoutMs: number | undefined;
  const probe = vi
    .spyOn(fixture.configStore.current().models, 'completeSimple')
    .mockImplementation((_model, _context, options) => {
      signal = options?.signal;
      timeoutMs = options?.timeoutMs;
      started.resolve();
      return new Promise(() => {});
    });
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = fixture.draft(BODY);
    await started.promise;
    expect(timeoutMs).toBe(120_000);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    const response = await pending;
    expect(response.status).toBe(504);
    expect(await readJson(response)).toMatchObject({ error: 'mouthpiece_timeout' });
    expect(signal?.aborted).toBe(true);
    expect(auditRows(fixture)).toEqual([
      { role: 'mouthpiece', state: 'error', errorCode: 'mouthpiece_timeout', finished: true },
    ]);
  } finally {
    vi.useRealTimers();
    probe.mockRestore();
  }
});

test('limits simultaneous drafts and cancels and drains them before Admin shutdown', async () => {
  const fixture = await mouthpieceFixture();
  const signals: AbortSignal[] = [];
  const started = Promise.withResolvers<void>();
  const probe = vi
    .spyOn(fixture.configStore.current().models, 'completeSimple')
    .mockImplementation((_model, _context, options) => {
      signals.push(options!.signal!);
      if (signals.length === 3) {
        started.resolve();
      }
      return new Promise(() => {});
    });
  try {
    const pending = Array.from({ length: 3 }, () => fixture.draft(BODY));
    await started.promise;
    const busy = await fixture.draft(BODY);
    expect(busy.status).toBe(429);
    expect(await readJson(busy)).toMatchObject({ error: 'mouthpiece_busy' });
    await fixture.server.stop();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    const stopped = await fixture.draft(BODY);
    expect(stopped.status).toBe(503);
    expect(await readJson(stopped)).toMatchObject({ error: 'server_stopping' });
    expect(probe).toHaveBeenCalledTimes(3);
    for (const response of await Promise.all(pending)) {
      expect(response.status).toBe(503);
      expect(await readJson(response)).toEqual({ error: 'mouthpiece_aborted', message: 'Admin server is stopping' });
    }
    expect(auditRows(fixture)).toEqual(
      Array.from({ length: 3 }, () => ({
        role: 'mouthpiece',
        state: 'error',
        errorCode: 'mouthpiece_aborted',
        finished: true,
      })),
    );
  } finally {
    probe.mockRestore();
  }
});
