/**
 * Filesystem and keychain failure boundaries for the combined connection PATCH:
 * unreadable key jars, rotation/repair reporting, no-op revision checks, body
 * limits and committed-but-unapplied responses. Runs against a real file, key
 * jar, reloader and AdminServer like the main connection-patch suite.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { readKeychain } from '../../src/platform/keychain.ts';
import { logEvents } from '../config/reload-fixtures.ts';
import { fileDiscord, started } from './discord-fixtures.ts';
import { readJson } from './fixtures.ts';

function patch(revision: string | null, body: unknown): RequestInit {
  return {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...(revision === null ? {} : { 'if-match': revision }) },
    body: JSON.stringify(body),
  };
}

test('PUT and PATCH can clear a token even when the key jar is unreadable', async () => {
  const envName = 'SUROWAN_TEST_CLEAR_KEY';
  process.env[envName] = 'test-provider-key';
  try {
    // Keep provider credentials out of the corrupted jar so the disabled-token
    // apply itself succeeds instead of failing on unrelated provider keys.
    const p = await started({
      transform: (config) => {
        config.providers.agent!.api_key = { env: envName };
        config.providers.vision!.api_key = { env: envName };
        config.providers.faux!.api_key = { env: envName };
      },
    });
    await writeFile(join(p.fixture.directory, 'key.json'), '{not valid json', 'utf8');
    const telegram = await readJson(await p.call('/telegram'));
    // Planning a non-null token reads the jar under the keychain error boundary.
    const refusedPut = await p.call('/telegram', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': telegram.revision },
      body: JSON.stringify({ token: 'new-token-value' }),
    });
    expect(refusedPut.status).toBe(500);
    expect(await readJson(refusedPut)).toMatchObject({ error: 'keychain_format' });
    const refusedPatch = await p.call('/telegram', patch(telegram.revision, { token: 'new-token-value' }));
    expect(refusedPatch.status).toBe(500);
    expect(await readJson(refusedPatch)).toMatchObject({ error: 'keychain_format' });
    expect(JSON.parse(await p.configText()).telegram.token).toEqual({ jar: 'telegram' });
    const cleared = await p.call('/telegram', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': telegram.revision },
      body: JSON.stringify({ token: null }),
    });
    expect(cleared.status).toBe(200);
    expect(await readJson(cleared)).toMatchObject({ token_configured: false });
    expect(JSON.parse(await p.configText()).telegram).not.toHaveProperty('token');

    const discord = await readJson(await p.call('/discord'));
    const patched = await p.call('/discord', patch(discord.revision, { token: null, process_bot_messages: true }));
    expect(patched.status).toBe(200);
    expect(await readJson(patched)).toMatchObject({
      token_configured: false,
      process_bot_messages: { saved: true, active: true },
    });
    expect(await fileDiscord(p)).not.toHaveProperty('token');
  } finally {
    delete process.env[envName];
  }
});

test('PATCH reports an in-place token rotation together with other edits in apply.applied', async () => {
  const p = await started();
  const before = await readJson(await p.call('/telegram'));
  const response = await p.call(
    '/telegram',
    patch(before.revision, {
      token: '123456789:AAH-rotated-in-place-secret',
      bucket_timing: { bucket_window_seconds: 20 },
    }),
  );
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body.apply.applied).toEqual(expect.arrayContaining(['telegram.bucket_window_seconds', 'telegram.token']));
  expect(body.apply.applied.filter((path: string) => path === 'telegram.token')).toHaveLength(1);
  expect(JSON.parse(await p.configText()).telegram.token).toEqual({ jar: 'telegram' });
  expect((await readKeychain(join(p.fixture.directory, 'key.json')))?.telegram?.value).toBe(
    '123456789:AAH-rotated-in-place-secret',
  );
});

test('PATCH reports a repaired dangling token together with other edits in apply.applied', async () => {
  const p = await started({
    transform: (config) => {
      config.telegram.token = { jar: 'ghost' };
    },
  });
  const before = await readJson(await p.call('/telegram'));
  const response = await p.call(
    '/telegram',
    patch(before.revision, {
      token: { value: '123456789:AAH-repaired-secret', name: 'ghost' },
      process_bot_messages: true,
    }),
  );
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body.apply.applied).toEqual(expect.arrayContaining(['telegram.process_bot_messages', 'telegram.token']));
  expect(body.apply.applied.filter((path: string) => path === 'telegram.token')).toHaveLength(1);
  expect((await readKeychain(join(p.fixture.directory, 'key.json')))?.ghost?.value).toBe(
    '123456789:AAH-repaired-secret',
  );
});

test('PATCH of the current token entry on a healthy connection is a no-op that applies nothing', async () => {
  const p = await started();
  expect((await p.fixture.reloader.reloadFromFile()).ok).toBe(true);
  const view = await readJson(await p.call('/discord'));
  const reloadsBefore = logEvents('config_reloaded').length;
  const response = await p.call('/discord', patch(view.revision, { token: { entry: 'discord' } }));
  expect(response.status).toBe(200);
  expect(await readJson(response)).toMatchObject({
    revision: view.revision,
    apply: { applied: [], restart_required: [] },
  });
  expect(logEvents('config_reloaded').length).toBe(reloadsBefore);
});

test('PATCH accepts a near-limit mixed body with a JSON-escaped 4096-character token', async () => {
  const p = await started();
  const before = await readJson(await p.call('/telegram'));
  const keywords = Array.from({ length: 850 }, (_, index) => `kw-${String(index).padStart(4, '0')}-${'x'.repeat(72)}`);
  // Six wire bytes per token character (`\u0074` -> `t`), the worst-case JSON escaping.
  const raw = `{"token":"${'\\u0074'.repeat(4_096)}","trigger_keywords":${JSON.stringify(keywords)},"bucket_timing":{"bucket_bump_seconds":5},"process_bot_messages":true}`;
  const bytes = Buffer.byteLength(raw, 'utf8');
  expect(bytes).toBeGreaterThan(90 * 1_024);
  expect(bytes).toBeLessThan(96 * 1_024);
  const response = await p.call('/telegram', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': before.revision },
    body: raw,
  });
  expect(response.status).toBe(200);
  const saved = await readJson(response);
  expect(saved.token_configured).toBe(true);
  expect(saved.trigger_keywords.saved).toHaveLength(keywords.length);
  expect(saved.process_bot_messages).toEqual({ saved: true, active: true });
  expect(saved.bucket_timing.saved.bucket_bump_seconds).toBe(5);
});

test('PATCH reports a committed file as file_written when applying it fails', async () => {
  const p = await started({
    onPublished: () => {
      throw new Error('publish boom');
    },
  });
  const before = await readJson(await p.call('/telegram'));
  const response = await p.call('/telegram', patch(before.revision, { bucket_timing: { bucket_window_seconds: 25 } }));
  expect(response.status).toBe(500);
  const errorBody = await readJson(response);
  expect(errorBody).toMatchObject({ error: 'publish_incomplete', file_written: true });
  expect(errorBody.message).toContain('configuration is active');
  expect(JSON.parse(await p.configText()).telegram.bucket_window_seconds).toBe(25);
  const after = await readJson(await p.call('/telegram'));
  expect(after.revision).not.toBe(before.revision);
  expect(after.bucket_timing.saved.bucket_window_seconds).toBe(25);
});

test('reconnect-only retry failures do not report file_written', async () => {
  const p = await started();
  const failed = {
    ok: false as const,
    code: 'publish_incomplete' as const,
    message: 'publish boom',
    fileWritten: true,
    status: p.fixture.reloader.status(),
  };
  const spy = vi
    .spyOn(p.fixture.reloader, 'writeSecretsAndApply')
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce(failed);
  try {
    p.connections.set('discord', {
      status: 'config_error',
      reason: 'intent_missing',
      since: '2026-01-01T00:00:00.000Z',
    });
    const discord = await readJson(await p.call('/discord'));
    const discordResponse = await p.call('/discord', patch(discord.revision, { token: { entry: 'discord' } }));
    expect(discordResponse.status).toBe(500);
    const discordBody = await readJson(discordResponse);
    expect(discordBody).toMatchObject({ error: 'publish_incomplete', message: 'publish boom' });
    expect(discordBody).not.toHaveProperty('file_written');

    p.connections.set('telegram', {
      status: 'config_error',
      reason: 'conflict',
      since: '2026-01-01T00:00:00.000Z',
    });
    const telegram = await readJson(await p.call('/telegram'));
    const telegramResponse = await p.call('/telegram', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': telegram.revision },
      body: JSON.stringify({ token: { entry: 'telegram' } }),
    });
    expect(telegramResponse.status).toBe(500);
    const telegramBody = await readJson(telegramResponse);
    expect(telegramBody).toMatchObject({ error: 'publish_incomplete', message: 'publish boom' });
    expect(telegramBody).not.toHaveProperty('file_written');
  } finally {
    spy.mockRestore();
  }
});

test('PATCH no-op rechecks the revision after planning', async () => {
  const p = await started();
  const view = await readJson(await p.call('/telegram'));
  const original = p.fixture.reloader.keychainSnapshot.bind(p.fixture.reloader);
  const spy = vi.spyOn(p.fixture.reloader, 'keychainSnapshot').mockImplementationOnce(async () => {
    const snapshot = await original();
    await p.fixture.patch((config) => {
      config.telegram.admins = [42, 43];
    });
    return snapshot;
  });
  try {
    const response = await p.call('/telegram', patch(view.revision, { token: { entry: 'telegram' } }));
    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({ error: 'config_conflict' });
  } finally {
    spy.mockRestore();
  }
});

test('PATCH no-op maps a revision read failure to config_invalid', async () => {
  const p = await started();
  const view = await readJson(await p.call('/telegram'));
  const original = p.fixture.reloader.revision.bind(p.fixture.reloader);
  let calls = 0;
  const spy = vi.spyOn(p.fixture.reloader, 'revision').mockImplementation(async () => {
    calls += 1;
    if (calls === 3) {
      throw new Error('config file moved');
    }
    return original();
  });
  try {
    const response = await p.call('/telegram', patch(view.revision, { token: { entry: 'telegram' } }));
    expect(response.status).toBe(422);
    expect(await readJson(response)).toMatchObject({ error: 'config_invalid', message: 'config file moved' });
  } finally {
    spy.mockRestore();
  }
});

test('persisted failure errors use storage-neutral wording', async () => {
  const p = await started();
  const failed = {
    ok: false as const,
    code: 'config_invalid' as const,
    message: 'boom',
    fileWritten: true,
    status: p.fixture.reloader.status(),
  };
  const spy = vi.spyOn(p.fixture.reloader, 'writeSecretsAndApply').mockResolvedValueOnce(failed);
  try {
    const view = await readJson(await p.call('/telegram'));
    const response = await p.call('/telegram', patch(view.revision, { token: 'fresh-token-value' }));
    expect(response.status).toBe(422);
    const body = await readJson(response);
    expect(body).toMatchObject({
      error: 'config_invalid',
      message: 'Connection settings were saved but not applied: boom',
      file_written: true,
    });
  } finally {
    spy.mockRestore();
  }
});
