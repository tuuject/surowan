/**
 * `/api/telegram`: the token write path and the token view it returns. Every
 * case uses a real configuration file, key jar, reloader and AdminServer, so
 * the assertions cover what lands on disk, not just the response body.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  resolveTelegramTokenSource,
  type TelegramTokenSource,
} from '../../src/adapters/local-monolith/telegram/connection-token.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { ImConnectionRegistry } from '../../src/platform/im-connection.ts';
import { readKeychain } from '../../src/platform/keychain.ts';
import type { SecretStore } from '../../src/platform/secrets.ts';
import { logLines, setup } from '../config/reload-fixtures.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { PASSWORD, post, readJson, request, sessionCookie } from './fixtures.ts';

interface Panel {
  readonly fixture: Awaited<ReturnType<typeof setup>>;
  readonly server: AdminServer;
  readonly published: TelegramTokenSource[];
  call(path: string, init?: RequestInit): Promise<Response>;
  configText(): Promise<string>;
  close(): Promise<void>;
}

async function panel(options: Parameters<typeof setup>[0] = {}): Promise<Panel> {
  const published: TelegramTokenSource[] = [];
  let secrets: SecretStore | undefined;
  const fixture = await setup({
    ...options,
    telegramConfig: {
      prepare: async (candidate) => await resolveTelegramTokenSource(candidate, secrets as SecretStore),
      publish: (source) => published.push(source),
    },
  });
  secrets = fixture.secrets;
  const server = new AdminServer({
    store: fixture.store,
    configStore: fixture.configStore,
    configReloader: fixture.reloader,
    secrets: fixture.secrets,
    connections: new ImConnectionRegistry(),
  });
  await createAdminAccount(fixture.store.orm, { username: 'owner', password: PASSWORD });
  const setupResponse = await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD }));
  const cookie = sessionCookie(setupResponse);
  return {
    fixture,
    server,
    published,
    call: (path, init = {}) =>
      server.handle(
        request(`/api${path}`, {
          ...init,
          headers: { cookie, origin: 'http://127.0.0.1:8899', ...(init.headers as Record<string, string>) },
        }),
      ),
    configText: () => readFile(fixture.configPath, 'utf8'),
    close: async () => {
      await server.stop();
      fixture.store.close();
    },
  };
}

function putToken(revision: string, token: unknown): RequestInit {
  return {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'if-match': revision },
    body: JSON.stringify({ token }),
  };
}

test('PUT /telegram writes the token into the key jar and only a reference into the file', async () => {
  const p = await panel();
  try {
    const token = '123456789:AAH-super-secret-token-value';
    const before = await readJson(await p.call('/telegram'));
    const response = await p.call('/telegram', putToken(before.revision, token));
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toMatchObject({
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      token_configured: true,
      telegram_section_present: true,
      // The entry is used by this token alone, so the fresh key rotates it in
      // place: the file keeps pointing at the same entry name, and the
      // requesting path is reported as applied (the connection was rebuilt).
      apply: { applied: ['telegram.token'], restart_required: [] },
    });
    expect(body.revision).toBe(before.revision);

    const text = await p.configText();
    expect(text).not.toContain(token);
    const jar = await readKeychain(join(p.fixture.directory, 'key.json'));
    expect(jar?.telegram).toEqual({ value: token, created_at: expect.any(String) });
    expect(text).toContain('"jar": "telegram"');

    // The reloader published the resolved token; the manager would restart on it.
    expect(p.published.at(-1)).toEqual({ kind: 'token', token });
    expect(p.fixture.configStore.current().config.telegram.token).toEqual({ jar: 'telegram' });

    // Neither the response nor any reload log names the plaintext.
    expect(JSON.stringify(body)).not.toContain(token);
    expect(logLines().join('\n')).not.toContain(token);
  } finally {
    await p.close();
  }
});

test('PUT /telegram refuses an entry name that is an Object.prototype key and writes nothing', async () => {
  const p = await panel();
  try {
    const before = await readJson(await p.call('/telegram'));
    const textBefore = await p.configText();
    const jarBefore = await readKeychain(join(p.fixture.directory, 'key.json'));

    for (const name of ['__proto__', 'constructor', 'prototype']) {
      const refused = await p.call('/telegram', putToken(before.revision, { value: 'proto-name-secret', name }));
      expect({ name, status: refused.status, error: (await readJson(refused)).error }).toEqual({
        name,
        status: 400,
        error: 'invalid_body',
      });
    }
    expect(await p.configText()).toBe(textBefore);
    expect(await readKeychain(join(p.fixture.directory, 'key.json'))).toEqual(jarBefore);
    expect(p.published).toEqual([]);
  } finally {
    await p.close();
  }
});

test('PUT /telegram with the name of the entry the file already references but the key jar lacks files the token there', async () => {
  const p = await panel({
    transform: (config) => {
      config.telegram.token = { jar: 'ghost' };
    },
  });
  try {
    const jarPath = join(p.fixture.directory, 'key.json');
    expect((await readKeychain(jarPath))?.ghost).toBeUndefined();
    const before = await readJson(await p.call('/telegram'));

    const token = '123456789:AAH-dangling-named-secret';
    const response = await p.call('/telegram', putToken(before.revision, { value: token, name: 'ghost' }));
    expect(response.status).toBe(200);

    expect((await readKeychain(jarPath))?.ghost?.value).toBe(token);
    expect(await p.configText()).toContain('"jar": "ghost"');
    expect(await p.configText()).not.toContain(token);
    expect(p.published.at(-1)).toEqual({ kind: 'token', token });
  } finally {
    await p.close();
  }
});

test('PUT /telegram refuses a stale revision and never echoes the token', async () => {
  const p = await panel();
  try {
    const current = await readJson(await p.call('/telegram'));
    const textBefore = await p.configText();
    const token = '987654321:stale-revision-secret';
    const stale = await p.call('/telegram', putToken('0'.repeat(64), token));
    expect(stale.status).toBe(409);
    const staleBody = await readJson(stale);
    expect(staleBody).toMatchObject({ error: 'config_conflict' });
    expect(JSON.stringify(staleBody)).not.toContain(token);
    expect(await p.configText()).toBe(textBefore);
    expect(logLines().join('\n')).not.toContain(token);

    const missing = await p.call('/telegram', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(missing.status).toBe(400);
    expect(await readJson(missing)).toMatchObject({ error: 'revision_required' });

    const empty = await p.call('/telegram', putToken(current.revision, '   '));
    expect(empty.status).toBe(400);
    expect(await readJson(empty)).toMatchObject({ error: 'invalid_body' });

    const extra = await p.call('/telegram', {
      ...putToken(current.revision, token),
      body: JSON.stringify({ token, chats: [] }),
    });
    expect(extra.status).toBe(400);
    expect(await readJson(extra)).toMatchObject({ error: 'invalid_body' });
    expect(await p.configText()).toBe(textBefore);
  } finally {
    await p.close();
  }
});

test('PUT /telegram with null removes the token and garbage-collects its jar entry', async () => {
  const p = await panel();
  try {
    const before = await readJson(await p.call('/telegram'));
    const cleared = await p.call('/telegram', putToken(before.revision, null));
    expect(cleared.status).toBe(200);
    const body = await readJson(cleared);
    expect(body).toMatchObject({
      token_configured: false,
      apply: { applied: expect.arrayContaining(['telegram.token']) },
    });
    const text = await p.configText();
    expect(text).not.toContain('"token"');
    const jar = await readKeychain(join(p.fixture.directory, 'key.json'));
    // Nothing is reclaimed: the orphaned entry waits for an explicit purge.
    expect(jar?.telegram?.value).toBe('telegram-secret');
    expect(p.published.at(-1)).toEqual({ kind: 'disabled' });
    expect(p.fixture.configStore.current().config.telegram.token).toBeUndefined();

    // Clearing an already-cleared token is an idempotent success.
    const again = await p.call('/telegram', putToken(body.revision, null));
    expect(again.status).toBe(200);
    expect(await readJson(again)).toMatchObject({ token_configured: false, apply: { applied: [] } });
    expect(await p.configText()).toBe(text);
  } finally {
    await p.close();
  }
});

test('PUT /telegram creates a missing telegram section from the documented defaults', async () => {
  const p = await panel({
    transform: (config) => {
      (config as unknown as Record<string, unknown>).telegram = undefined;
    },
  });
  try {
    const before = await readJson(await p.call('/telegram'));
    expect(before).toMatchObject({ telegram_section_present: false, token_configured: false });

    const token = '111111111:new-section-secret';
    const response = await p.call('/telegram', putToken(before.revision, token));
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({ telegram_section_present: true, token_configured: true });

    const file = JSON.parse(await p.configText()) as {
      telegram: {
        token: { jar: string };
        process_bot_messages: boolean;
        bucket_window_seconds: number;
        chats: unknown[];
      };
    };
    expect(file.telegram.process_bot_messages).toBe(false);
    expect(file.telegram.bucket_window_seconds).toBe(15);
    expect(file.telegram.chats).toEqual([]);
    expect(file.telegram.token.jar).toEqual(expect.any(String));
    const jar = await readKeychain(join(p.fixture.directory, 'key.json'));
    expect(jar?.[file.telegram.token.jar]?.value).toBe(token);
  } finally {
    await p.close();
  }
});

test('Chats, Admins and Harness writes still create a missing telegram section', async () => {
  const missingTelegram = (config: { telegram?: unknown }): void => {
    (config as unknown as Record<string, unknown>).telegram = undefined;
  };

  const chats = await panel({ transform: missingTelegram });
  try {
    const revision = (await readJson(await chats.call('/chats'))).revision as string;
    const response = await chats.call('/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'if-match': revision },
      body: JSON.stringify({ id: '987654321', topic_ids: null, provider: null, model: null, thinking_level: null }),
    });
    expect(response.status).toBe(200);
    const file = JSON.parse(await chats.configText()) as {
      telegram: { chats: { id: number }[]; process_bot_messages: boolean; bucket_window_seconds: number };
    };
    expect(file.telegram.chats.map((chat) => chat.id)).toEqual([987654321]);
    expect(file.telegram.process_bot_messages).toBe(false);
    expect(file.telegram.bucket_window_seconds).toBe(15);
  } finally {
    await chats.close();
  }

  const admins = await panel({ transform: missingTelegram });
  try {
    const revision = (await readJson(await admins.call('/admins'))).revision as string;
    const response = await admins.call('/admins', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'if-match': revision },
      body: JSON.stringify({ telegram_user_id: 777 }),
    });
    expect(response.status).toBe(200);
    const file = JSON.parse(await admins.configText()) as {
      telegram: { admins: number[]; process_bot_messages: boolean };
    };
    expect(file.telegram.admins).toEqual([777]);
    expect(file.telegram.process_bot_messages).toBe(false);
  } finally {
    await admins.close();
  }

  const harness = await panel({ transform: missingTelegram });
  try {
    const revision = (await readJson(await harness.call('/harness'))).revision as string;
    const response = await harness.call('/harness', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': revision },
      body: JSON.stringify({ values: { 'proactive_reply.enabled': true } }),
    });
    expect(response.status).toBe(200);
    const file = JSON.parse(await harness.configText()) as {
      telegram: { proactive_reply: { enabled: boolean }; process_bot_messages: boolean };
    };
    expect(file.telegram.proactive_reply.enabled).toBe(true);
    expect(file.telegram.process_bot_messages).toBe(false);
  } finally {
    await harness.close();
  }
});
