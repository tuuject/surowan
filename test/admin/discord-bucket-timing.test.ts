/**
 * `/api/discord/bucket-timing`: the three `discord.bucket_*` fields the panel
 * saves. They are hot (the next batch opens with them, a batch already collecting
 * keeps the timing it opened with), apply to the Discord section alone, and are
 * validated against the whole file.
 */
import { expect, test } from 'vitest';
import { resolveBucketTiming } from '../../src/platform/config/resolve.ts';
import { fileDiscord, put, started } from './discord-fixtures.ts';
import { readJson } from './fixtures.ts';

test('PUT /discord/bucket-timing writes the Discord section, applies at once and leaves Telegram alone', async () => {
  const p = await started();
  const before = await readJson(await p.call('/discord'));
  const textBefore = JSON.parse(await p.configText()) as { telegram: Record<string, unknown> };

  const written = { bucket_window_seconds: 10, bucket_max_seconds: 60, bucket_bump_seconds: 5 };
  const response = await p.call('/discord/bucket-timing', put(before.revision, written));
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body).toMatchObject({
    bucket_timing: { saved: written, active: written },
    apply: {
      applied: ['discord.bucket_bump_seconds', 'discord.bucket_max_seconds', 'discord.bucket_window_seconds'],
      restart_required: [],
    },
  });
  expect(body.revision).not.toBe(before.revision);
  expect(await fileDiscord(p)).toMatchObject(written);
  const config = p.fixture.configStore.current().config;
  expect(resolveBucketTiming(config, 'discord')).toEqual({ windowSeconds: 10, maxSeconds: 60, bumpSeconds: 5 });
  // Each host keeps its own timing: Telegram still runs on what it had.
  expect(resolveBucketTiming(config, 'telegram')).toEqual({ windowSeconds: 15, maxSeconds: 15, bumpSeconds: 0 });
  expect((JSON.parse(await p.configText()) as { telegram: unknown }).telegram).toEqual(textBefore.telegram);

  // `null` removes an optional field; a write that changes nothing leaves the file alone.
  const cleared = await p.call(
    '/discord/bucket-timing',
    put(body.revision, { bucket_max_seconds: null, bucket_bump_seconds: null }),
  );
  expect(cleared.status).toBe(200);
  const file = await fileDiscord(p);
  expect(file).not.toHaveProperty('bucket_max_seconds');
  expect(file).not.toHaveProperty('bucket_bump_seconds');
  const text = await p.configText();
  const noop = await p.call(
    '/discord/bucket-timing',
    put((await readJson(cleared)).revision, { bucket_window_seconds: 10, bucket_bump_seconds: 0 }),
  );
  expect(noop.status).toBe(200);
  expect((await readJson(noop)).apply).toEqual({ applied: [], restart_required: [], outside_serve: [] });
  expect(await p.configText()).toBe(text);
});

test('PUT /discord/bucket-timing rejects malformed bodies, stale revisions and timings the whole file refuses', async () => {
  const p = await started({
    transform: (config) => {
      config.agent!.context!.idle_grace_seconds = 30;
    },
  });
  const { revision } = await readJson(await p.call('/discord'));
  const text = await p.configText();
  const rejected = async (init: RequestInit, status: number, error: string): Promise<void> => {
    const response = await p.call('/discord/bucket-timing', init);
    expect({ status: response.status, error: (await readJson(response)).error }).toEqual({ status, error });
  };
  await rejected(put(null, { bucket_window_seconds: 10 }), 400, 'revision_required');
  await rejected(put('0'.repeat(64), { bucket_window_seconds: 10 }), 409, 'config_conflict');
  await rejected(put(revision, {}), 400, 'invalid_body');
  await rejected(put(revision, { token: 'x' }), 400, 'invalid_body');
  await rejected(put(revision, { bucket_window_seconds: null }), 400, 'invalid_bucket_timing');
  await rejected(put(revision, { bucket_window_seconds: 301 }), 400, 'invalid_bucket_timing');
  await rejected(put(revision, { bucket_max_seconds: '30' }), 400, 'invalid_bucket_timing');
  // The message names the section the field belongs to.
  const named = await readJson(await p.call('/discord/bucket-timing', put(revision, { bucket_window_seconds: 301 })));
  expect(named.message).toContain('discord.bucket_window_seconds');

  const belowWindow = await p.call('/discord/bucket-timing', put(revision, { bucket_max_seconds: 10 }));
  expect(belowWindow.status).toBe(422);
  expect((await readJson(belowWindow)).message).toContain('discord.bucket_window_seconds');
  // A ceiling past the idle grace would never attach its batch.
  const pastGrace = await p.call('/discord/bucket-timing', put(revision, { bucket_max_seconds: 60 }));
  expect(pastGrace.status).toBe(422);
  expect(await p.configText()).toBe(text);
  expect(p.fixture.configStore.current().config.discord.bucket_max_seconds).toBeUndefined();

  const within = await p.call('/discord/bucket-timing', put(revision, { bucket_max_seconds: 30 }));
  expect(within.status).toBe(200);
  expect((await readJson(within)).bucket_timing.active.bucket_max_seconds).toBe(30);
});
