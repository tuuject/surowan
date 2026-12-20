/**
 * `PATCH /api/telegram` and `PATCH /api/discord`: one revision-checked write
 * for any combination of token, bucket timing, trigger keywords and bot-message
 * policy, followed by one attempt to apply it. Every case runs a real file, key
 * jar, reloader and AdminServer, so the assertions cover what lands on disk and
 * what the running configuration adopted.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { readKeychain } from '../../src/platform/keychain.ts';
import { logEvents, logLines } from '../config/reload-fixtures.ts';
import { DISCORD_SECTION, fileDiscord, started } from './discord-fixtures.ts';
import { readJson } from './fixtures.ts';

function patch(revision: string | null, body: unknown): RequestInit {
  return {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...(revision === null ? {} : { 'if-match': revision }) },
    body: JSON.stringify(body),
  };
}

test('PATCH /telegram saves token, bucket timing, trigger keywords and bot-message policy in one write', async () => {
  const p = await started();
  const before = await readJson(await p.call('/telegram'));
  const token = '123456789:AAH-combined-secret-token';
  const reloadsBefore = logEvents('config_reloaded').length;
  const response = await p.call(
    '/telegram',
    patch(before.revision, {
      token,
      bucket_timing: { bucket_window_seconds: 10, bucket_max_seconds: 60, bucket_bump_seconds: 5 },
      trigger_keywords: ['  Wake ', 'wake', 'UP'],
      process_bot_messages: true,
    }),
  );
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body).toMatchObject({
    revision: expect.stringMatching(/^[a-f0-9]{64}$/),
    token_configured: true,
    token_source: { kind: 'entry', name: 'telegram' },
    bucket_timing: {
      saved: { bucket_window_seconds: 10, bucket_max_seconds: 60, bucket_bump_seconds: 5 },
      active: { bucket_window_seconds: 10, bucket_max_seconds: 60, bucket_bump_seconds: 5 },
    },
    trigger_keywords: { saved: ['Wake', 'UP'], active: ['Wake', 'UP'] },
    process_bot_messages: { saved: true, active: true },
  });
  expect(body.revision).not.toBe(before.revision);
  expect(body.apply.applied).toEqual(
    expect.arrayContaining([
      'telegram.bucket_bump_seconds',
      'telegram.bucket_max_seconds',
      'telegram.bucket_window_seconds',
      'telegram.participation',
      'telegram.process_bot_messages',
    ]),
  );
  // All edits were applied by one reload, not one per field.
  expect(logEvents('config_reloaded').length).toBe(reloadsBefore + 1);

  const text = await p.configText();
  expect(text).not.toContain(token);
  const file = JSON.parse(text) as {
    telegram: {
      token: { jar: string };
      process_bot_messages: boolean;
      bucket_window_seconds: number;
      bucket_max_seconds: number;
      bucket_bump_seconds: number;
      participation: unknown;
    };
  };
  expect(file.telegram).toMatchObject({
    token: { jar: expect.any(String) },
    process_bot_messages: true,
    bucket_window_seconds: 10,
    bucket_max_seconds: 60,
    bucket_bump_seconds: 5,
    participation: { trigger_keywords: ['Wake', 'UP'] },
  });
  const jar = await readKeychain(join(p.fixture.directory, 'key.json'));
  expect(jar?.[file.telegram.token.jar]?.value).toBe(token);
  expect(JSON.stringify(body)).not.toContain(token);
  expect(logLines().join('\n')).not.toContain(token);

  // A programmatic credential gets the same view without the session-only token source.
  const programmaticBefore = await readJson(await p.callWithKey('/telegram'));
  const programmatic = await p.callWithKey(
    '/telegram',
    patch(programmaticBefore.revision, { process_bot_messages: false }),
  );
  expect(programmatic.status).toBe(200);
  const programmaticBody = await readJson(programmatic);
  expect(programmaticBody).not.toHaveProperty('token_source');
  expect(programmaticBody.process_bot_messages).toEqual({ saved: false, active: false });
});

test('PATCH /telegram rejects every malformed part before writing anything and never echoes the token', async () => {
  const p = await started();
  const before = await readJson(await p.call('/telegram'));
  const textBefore = await p.configText();
  const jarBefore = await readKeychain(join(p.fixture.directory, 'key.json'));
  const secret = '123456789:AAH-must-not-be-written-or-echoed';

  const rejected = async (body: unknown, error: string): Promise<void> => {
    const response = await p.call('/telegram', patch(before.revision, body));
    const payload = await readJson(response);
    expect({ body, status: response.status, error: payload.error }).toEqual({
      body,
      status: 400,
      error,
    });
    expect(JSON.stringify(payload)).not.toContain(secret);
  };

  await rejected({}, 'invalid_body');
  await rejected({ chats: [] }, 'invalid_body');
  await rejected({ token: secret, extra: true }, 'invalid_body');
  await rejected({ bucket_timing: { bucket_window_seconds: 10 }, unknown: true }, 'invalid_body');
  // A valid token does not rescue an invalid sibling: nothing is filed anywhere.
  await rejected({ token: secret, bucket_timing: { bucket_window_seconds: 301 } }, 'invalid_bucket_timing');
  await rejected({ token: secret, bucket_timing: { bucket_bump_seconds: '5' } }, 'invalid_bucket_timing');
  await rejected({ token: secret, bucket_timing: null }, 'invalid_body');
  await rejected({ token: secret, trigger_keywords: [''] }, 'invalid_body');
  await rejected({ token: secret, trigger_keywords: 'wake' }, 'invalid_body');
  await rejected({ token: secret, process_bot_messages: 'yes' }, 'invalid_body');
  await rejected({ token: { value: 'bad token with spaces' } }, 'invalid_body');
  await rejected({ token: { entry: 'missing-entry' } }, 'keychain_missing');

  expect(await p.configText()).toBe(textBefore);
  expect(await readKeychain(join(p.fixture.directory, 'key.json'))).toEqual(jarBefore);
  expect(logLines().join('\n')).not.toContain(secret);
  expect(JSON.parse(await p.configText()).telegram.token).toEqual({ jar: 'telegram' });
});

test('PATCH /telegram refuses a missing or stale revision without writing', async () => {
  const p = await started();
  const before = await readJson(await p.call('/telegram'));
  const textBefore = await p.configText();

  const missing = await p.call('/telegram', patch(null, { bucket_timing: { bucket_window_seconds: 10 } }));
  expect(missing.status).toBe(400);
  expect(await readJson(missing)).toMatchObject({ error: 'revision_required' });

  const stale = await p.call(
    '/telegram',
    patch('0'.repeat(64), {
      token: '123456789:stale-secret',
      bucket_timing: { bucket_window_seconds: 10 },
      trigger_keywords: ['stale'],
      process_bot_messages: true,
    }),
  );
  expect(stale.status).toBe(409);
  expect(await readJson(stale)).toMatchObject({ error: 'config_conflict' });
  expect(await p.configText()).toBe(textBefore);
  expect((await readJson(await p.call('/telegram'))).revision).toBe(before.revision);
});

test('PATCH /discord with a token retry reconnects a config-error connection and reports it applied', async () => {
  const p = await started();
  expect((await p.fixture.reloader.reloadFromFile()).ok).toBe(true);
  p.published.length = 0;
  const view = await readJson(await p.call('/discord'));
  p.connections.set('discord', {
    status: 'config_error',
    reason: 'intent_missing',
    since: '2026-01-01T00:00:00.000Z',
  });

  const response = await p.call('/discord', patch(view.revision, { token: { entry: 'discord' } }));
  expect(response.status).toBe(200);
  const body = await readJson(response);
  expect(body).toMatchObject({
    revision: view.revision,
    token_configured: true,
    token_source: { kind: 'entry', name: 'discord' },
    apply: { applied: expect.arrayContaining(['discord.token']) },
  });
  expect(p.published).toEqual([{ kind: 'token', token: 'discord-secret' }]);
  expect(await p.configText()).not.toContain('discord-secret');

  // Once healthy, the same token-only save no longer nudges the manager.
  p.connections.set('discord', {
    status: 'connected',
    since: '2026-01-01T00:00:00.000Z',
    bot: { id: '1100000000000000042', username: 'surowan' },
  });
  const again = await p.call('/discord', patch(view.revision, { token: { entry: 'discord' } }));
  expect(again.status).toBe(200);
  expect((await readJson(again)).apply.applied).toEqual([]);
  expect(p.published).toEqual([{ kind: 'token', token: 'discord-secret' }]);
});

test('PATCH /discord clears the token with null, keeps the section and is idempotent', async () => {
  const p = await started();
  const before = await readJson(await p.call('/discord'));
  const cleared = await p.call('/discord', patch(before.revision, { token: null, process_bot_messages: true }));
  expect(cleared.status).toBe(200);
  const body = await readJson(cleared);
  expect(body).toMatchObject({
    discord_section_present: true,
    token_configured: false,
    token_source: null,
    process_bot_messages: { saved: true, active: true },
    apply: { applied: expect.arrayContaining(['discord.token', 'discord.process_bot_messages']) },
  });
  expect(body.revision).not.toBe(before.revision);
  const file = await fileDiscord(p);
  expect(file).not.toHaveProperty('token');
  expect(file.process_bot_messages).toBe(true);
  expect((await readKeychain(join(p.fixture.directory, 'key.json')))?.discord?.value).toBe('discord-secret');
  expect(p.published.at(-1)).toEqual({ kind: 'disabled' });

  const text = await p.configText();
  const again = await p.call('/discord', patch(body.revision, { token: null }));
  expect(again.status).toBe(200);
  expect(await readJson(again)).toMatchObject({ token_configured: false, apply: { applied: [] } });
  expect(await p.configText()).toBe(text);
});

test('PATCH /discord rejects an invalid field without touching the file or keychain', async () => {
  const p = await started({ discord: { ...DISCORD_SECTION, token: { jar: 'discord' } } });
  const before = await readJson(await p.call('/discord'));
  const textBefore = await p.configText();
  const jarBefore = await readKeychain(join(p.fixture.directory, 'key.json'));
  const response = await p.call('/discord', patch(before.revision, { token: 'new-secret', bucket_timing: {} }));
  expect(response.status).toBe(400);
  expect((await readJson(response)).error).toBe('invalid_body');
  expect(await p.configText()).toBe(textBefore);
  expect(await readKeychain(join(p.fixture.directory, 'key.json'))).toEqual(jarBefore);
  expect(await readFile(p.fixture.configPath, 'utf8')).toBe(textBefore);
});
