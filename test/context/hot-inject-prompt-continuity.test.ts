import { fauxAssistantMessage, fauxToolCall, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import { afterAll, expect, test } from 'vitest';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import { purgeExpiredData } from '../../src/store/store.ts';
import { cleanupFixtureDirectories, fauxAgent, fixture, update, withoutIdleWait } from './hot-inject-fixtures.ts';

afterAll(cleanupFixtureDirectories);

test('a prompt change reaches the next run, which still carries what was said before', async () => {
  const setup = await fixture(withoutIdleWait);
  const faux = fauxAgent();
  const scheduler = new BucketScheduler(setup.store, setup.configStore, async () => ({
    state: 'completed',
    reason: 'done',
  }));
  const run = async (no: number, text: string, systemPrompt: string): Promise<bigint> => {
    setup.ingestion.ingest(update(no, 9 + no, text), new Date());
    const [id] = scheduler.processDue(new Date());
    if (id === undefined) {
      throw new Error('Expected an invocation');
    }
    const { runtime, snapshot } = await setup.runtimeAndSnapshot(faux, { systemPrompt });
    expect(await runtime.run(id, snapshot, new AbortController().signal)).toEqual({
      state: 'completed',
      reason: 'completed',
    });
    setup.store.db
      .prepare("UPDATE invocations SET state = 'completed', finished_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
    setup.store.db
      .prepare("UPDATE buckets SET state = 'completed' WHERE id = (SELECT bucket_id FROM invocations WHERE id = ?)")
      .run(id);
    return id;
  };
  const storedPrompts = () =>
    setup.store.db
      .prepare<[], { id: bigint; text: string }>(
        `SELECT i.id, p.text FROM invocations i
           JOIN system_prompt_texts p ON p.hash = i.system_prompt_hash ORDER BY i.id`,
      )
      .all();
  try {
    let request = { system: '', messages: '' };
    faux.setResponses([
      () =>
        fauxAssistantMessage(fauxToolCall('send', { kind: 'text', text: 'first answer' }), { stopReason: 'toolUse' }),
      () => fauxAssistantMessage(''),
      ({ messages }) => {
        request = { system: getCurrentSystemPrompt(messages), messages: JSON.stringify(messages) };
        return fauxAssistantMessage('');
      },
    ]);
    const first = await run(1, 'first question', 'You are prompt A.');
    const second = await run(2, 'second question', 'You are prompt B.');

    expect(request.system).toContain('You are prompt B.');
    expect(request.messages).not.toContain('You are prompt A.');
    for (const text of ['first question', 'first answer', 'second question']) {
      expect(request.messages).toContain(text);
    }

    // Each run names the prompt it used, and the full text is kept beside it.
    expect(storedPrompts()).toEqual([
      { id: first, text: expect.stringContaining('You are prompt A.') },
      { id: second, text: request.system },
    ]);

    // A prompt text goes once retention has removed every run that used it.
    setup.store.db
      .prepare(
        "UPDATE invocations SET created_at = '2020-01-01T00:00:00.000Z', finished_at = '2020-01-01T00:00:00.000Z' WHERE id = ?",
      )
      .run(first);
    purgeExpiredData(setup.store.orm, setup.config);
    expect(storedPrompts().map((row) => row.id)).toEqual([second]);
    expect(setup.store.db.prepare('SELECT COUNT(*) AS count FROM system_prompt_texts').get()).toEqual({ count: 1n });
  } finally {
    await scheduler.stop();
    setup.store.close();
  }
}, 30_000);
