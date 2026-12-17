import { updateChatParticipation } from '../../src/ingress/admin/chat/participation.ts';
import { expect, test } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import type { FileConfig } from '../../src/platform/config/index.ts';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { compileParticipation } from '../../src/platform/participation.ts';

import { fixture } from './chats-fixtures.ts';
import type { ChatWriteResponse } from '../../apps/admin-next/src/lib/api/chats.ts';

test('removing active windows preserves other participation fields instead of faking an unrestricted chat', async () => {
  const f = await fixture();
  const file = JSON.parse(await readFile(f.path, 'utf8')) as FileConfig;
  const chat = file.telegram!.chats[1];
  if (chat === undefined || chat.id !== -100100) {
    throw new Error('Fixture chat missing');
  }
  chat.participation = { active_windows: [{ start: '09:00', end: '10:00' }], trigger_keywords: ['help'] };
  await writeFile(f.path, JSON.stringify(file));
  const { revision } = await f.view();
  const removed = await f.write('/chats/-100100/participation', 'PUT', { active_windows: null }, revision);
  expect(removed.status).toBe(200);
  const result = (await removed.json()) as ChatWriteResponse;
  expect(result.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    trigger_keywords: ['help'],
  });
  expect((await loadConfig(f.path)).fileConfig.telegram?.chats[1]?.participation).toEqual({
    trigger_keywords: ['help'],
  });
  // Removing again is a no-op that keeps the bytes.
  const bytes = await readFile(f.path, 'utf8');
  const repeat = await f.write('/chats/-100100/participation', 'PUT', { active_windows: null }, result.revision);
  expect(repeat.status).toBe(200);
  expect(await readFile(f.path, 'utf8')).toBe(bytes);
});

test('participation edits validate body, chat type and revision without touching file or active state', async () => {
  const f = await fixture();
  const before = await readFile(f.path, 'utf8');
  const active = f.configStore.current();
  const { revision } = await f.view();
  const badBodies = [
    {},
    { active_windows: '09:00' },
    { active_windows: [{ start: '9:00', end: '10:00' }] },
    { active_windows: [{ start: '09:00', end: '24:60' }] },
    { active_windows: [{ start: '09:00', end: '09:00' }] },
    { active_windows: [{ start: '09:00', end: '10:00', days: [8] }] },
    { active_windows: [{ start: '09:00', end: '10:00', days: [] }] },
    { active_windows: [{ start: '09:00', end: '10:00' }], extra: true },
    { trigger_keywords: 'not-an-array' },
    { trigger_keywords: [1] },
    { trigger_keywords: [''] },
    { trigger_keywords: ['   '] },
  ];
  for (const body of badBodies) {
    const response = await f.write('/chats/-100100/participation', 'PUT', body, revision);
    expect(response.status, JSON.stringify(body)).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_body' });
    expect(await readFile(f.path, 'utf8')).toBe(before);
    expect(f.configStore.current()).toBe(active);
  }
  // Private chats never gate, so they cannot carry windows or keywords.
  const privy = await f.write('/chats/123456789/participation', 'PUT', { active_windows: [] }, revision);
  expect(privy.status).toBe(400);
  expect(await privy.json()).toMatchObject({ error: 'invalid_body' });
  const privyKeywords = await f.write(
    '/chats/123456789/participation',
    'PUT',
    { trigger_keywords: ['wake'] },
    revision,
  );
  expect(privyKeywords.status).toBe(400);
  expect(await privyKeywords.json()).toMatchObject({ error: 'invalid_body' });
  expect((await f.write('/chats/99/participation', 'PUT', { active_windows: [] }, revision)).status).toBe(404);
  expect((await f.write('/chats/-100100/participation', 'POST', { active_windows: [] }, revision)).status).toBe(405);
  const unrevisioned = await f.call('/chats/-100100/participation', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ active_windows: [] }),
  });
  expect(unrevisioned.status).toBe(400);
  expect(await unrevisioned.json()).toMatchObject({ error: 'revision_required' });
  expect(await readFile(f.path, 'utf8')).toBe(before);
  expect(f.configStore.current()).toBe(active);
});

test('ask-only patches preserve windows, remove empty objects and reject private chats', async () => {
  const f = await fixture();
  let revision = (await f.view()).revision;
  for (const [body, expected] of [
    [{ ask_only: true }, { ask_only: true }],
    [
      { active_windows: [], ask_only: false },
      { active_windows: [], ask_only: false },
    ],
    [{ ask_only: true }, { active_windows: [], ask_only: true }],
    [{ ask_only: null }, { active_windows: [] }],
    [{ active_windows: null }, null],
  ] as const) {
    const response = await f.write('/chats/-100100/participation', 'PUT', body, revision);
    expect(response.status).toBe(200);
    const view = (await response.json()) as ChatWriteResponse;
    expect(view.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual(expected);
    revision = view.revision;
  }
  expect((await f.write('/chats/123456789/participation', 'PUT', { ask_only: true }, revision)).status).toBe(400);
});

test('ask-only emits sub-path edits and keeps handwritten participation comments', async () => {
  const f = await fixture((config) => {
    config.telegram.chats[1]!.participation = { trigger_keywords: ['help'], attention_window_seconds: 90 };
  });
  const bytes = (await readFile(f.path, 'utf8')).replace(
    '"trigger_keywords":',
    '// keep this keyword rationale\n"trigger_keywords":',
  );
  await writeFile(f.path, bytes);
  const loaded = await loadConfig(f.path);
  expect(updateChatParticipation(loaded.fileConfig, 'telegram', -100100, { ask_only: true })).toEqual([
    { path: ['telegram', 'chats', 1, 'participation', 'ask_only'], value: true },
  ]);
  const response = await f.write('/chats/-100100/participation', 'PUT', { ask_only: true }, (await f.view()).revision);
  expect(response.status).toBe(200);
  expect(await readFile(f.path, 'utf8')).toContain('// keep this keyword rationale');
  expect((await loadConfig(f.path)).fileConfig.telegram?.chats[1]?.participation).toEqual({
    trigger_keywords: ['help'],
    attention_window_seconds: 90,
    ask_only: true,
  });
});

test('chat keywords are trimmed, de-duplicated case-insensitively and removed cleanly', async () => {
  const f = await fixture();
  const { revision } = await f.view();
  const saved = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { trigger_keywords: ['  Wake ', 'wake', 'UP', 'up'] },
    revision,
  );
  expect(saved.status).toBe(200);
  const result = (await saved.json()) as ChatWriteResponse;
  expect(result.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    trigger_keywords: ['Wake', 'UP'],
  });
  expect((await loadConfig(f.path)).fileConfig.telegram?.chats[1]?.participation).toEqual({
    trigger_keywords: ['Wake', 'UP'],
  });
  expect(result.apply.restart_required).toEqual([]);

  // Adding another field keeps the existing keywords when only that field is patched.
  const windows = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { active_windows: [{ start: '09:00', end: '10:00' }] },
    result.revision,
  );
  expect(windows.status).toBe(200);
  const withWindows = (await windows.json()) as ChatWriteResponse;
  expect(withWindows.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    trigger_keywords: ['Wake', 'UP'],
    active_windows: [{ start: '09:00', end: '10:00' }],
  });

  // Empty array removes only the keyword field while other fields remain.
  const clearedKeywords = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { trigger_keywords: [] },
    withWindows.revision,
  );
  expect(clearedKeywords.status).toBe(200);
  const withoutKeywords = (await clearedKeywords.json()) as ChatWriteResponse;
  expect(withoutKeywords.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    active_windows: [{ start: '09:00', end: '10:00' }],
  });

  // Deleting the last keywords and the last other field removes the whole participation block;
  // an empty object would turn the Chat trigger-only.
  const keywordsAgain = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { trigger_keywords: ['only'] },
    withoutKeywords.revision,
  );
  expect(keywordsAgain.status).toBe(200);
  const withKeyword = (await keywordsAgain.json()) as ChatWriteResponse;
  const clearedWindows = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { active_windows: null },
    withKeyword.revision,
  );
  expect(clearedWindows.status).toBe(200);
  const keywordOnly = (await clearedWindows.json()) as ChatWriteResponse;
  expect(keywordOnly.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    trigger_keywords: ['only'],
  });
  const removed = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { trigger_keywords: null },
    keywordOnly.revision,
  );
  expect(removed.status).toBe(200);
  const gone = (await removed.json()) as ChatWriteResponse;
  expect(gone.items.find((item) => item.id === '-100100')?.saved?.participation).toBeNull();
  expect((await loadConfig(f.path)).fileConfig.telegram?.chats[1]).not.toHaveProperty('participation');
  // Clearing again is a no-op that leaves the bytes alone.
  const bytes = await readFile(f.path, 'utf8');
  const repeat = await f.write('/chats/-100100/participation', 'PUT', { trigger_keywords: [] }, gone.revision);
  expect(repeat.status).toBe(200);
  expect(await readFile(f.path, 'utf8')).toBe(bytes);
});

test('adding keywords to an empty Chat participation keeps gating across global configurations', async () => {
  const cases: readonly {
    readonly name: string;
    readonly global: NonNullable<FileConfig['telegram']>['participation'];
    readonly materialized: boolean;
  }[] = [
    { name: 'global undefined', global: undefined, materialized: true },
    { name: 'global keywords only', global: { trigger_keywords: ['Global'] }, materialized: true },
    {
      name: 'global windows',
      global: {
        active_windows: [{ start: '09:00', end: '10:00' }],
        attention_window_seconds: 90,
      },
      materialized: false,
    },
    { name: 'global empty object', global: {}, materialized: false },
  ];
  for (const entry of cases) {
    const f = await fixture((config) => {
      if (entry.global !== undefined) {
        config.telegram.participation = structuredClone(entry.global);
      }
      config.telegram.chats[1]!.participation = {};
    });
    const before = compileParticipation({
      global: f.configStore.current().config.telegram.participation,
      chat: f.configStore.current().config.telegram.chats[1]?.participation,
      timezone: 'UTC',
    });
    expect(before?.gated, entry.name).toBe(true);
    const response = await f.write(
      '/chats/-100100/participation',
      'PUT',
      { trigger_keywords: ['  Wake ', 'wake'] },
      (await f.view()).revision,
    );
    expect(response.status, entry.name).toBe(200);
    const expected = entry.materialized
      ? { active_windows: [], trigger_keywords: ['Wake'] }
      : { trigger_keywords: ['Wake'] };
    const result = (await response.json()) as ChatWriteResponse;
    expect(result.items.find((item) => item.id === '-100100')?.saved?.participation, entry.name).toEqual(expected);
    expect((await loadConfig(f.path)).fileConfig.telegram?.chats[1]?.participation, entry.name).toEqual(expected);
    const after = compileParticipation({
      global: f.configStore.current().config.telegram.participation,
      chat: f.configStore.current().config.telegram.chats[1]?.participation,
      timezone: 'UTC',
    });
    expect(after?.gated, entry.name).toBe(before?.gated);
    expect(after?.windows, entry.name).toEqual(before?.windows);
    expect(after?.windowSeconds, entry.name).toBe(before?.windowSeconds);
  }
});

test('materialized Chat windows can be cleared back to unrestricted by the panel', async () => {
  const f = await fixture((config) => {
    config.telegram.chats[1]!.participation = {};
  });
  const materialized = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { trigger_keywords: ['Wake'] },
    (await f.view()).revision,
  );
  expect(materialized.status).toBe(200);
  const materializedBody = (await materialized.json()) as ChatWriteResponse;
  expect(materializedBody.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    active_windows: [],
    trigger_keywords: ['Wake'],
  });
  expect((await loadConfig(f.path)).fileConfig.telegram?.chats[1]?.participation).toHaveProperty('active_windows');
  expect(
    compileParticipation({
      global: f.configStore.current().config.telegram.participation,
      chat: f.configStore.current().config.telegram.chats[1]?.participation,
      timezone: 'UTC',
    })?.gated,
  ).toBe(true);

  const unrestricted = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { active_windows: null },
    materializedBody.revision,
  );
  expect(unrestricted.status).toBe(200);
  const unrestrictedBody = (await unrestricted.json()) as ChatWriteResponse;
  expect(unrestrictedBody.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    trigger_keywords: ['Wake'],
  });
  const after = compileParticipation({
    global: f.configStore.current().config.telegram.participation,
    chat: f.configStore.current().config.telegram.chats[1]?.participation,
    timezone: 'UTC',
  });
  expect(after?.gated).toBe(false);
});

test('a false switch on an empty Chat participation materializes empty windows, while null windows cancels it', async () => {
  const f = await fixture((config) => {
    config.telegram.chats[1]!.participation = {};
  });
  const response = await f.write('/chats/-100100/participation', 'PUT', { ask_only: false }, (await f.view()).revision);
  expect(response.status).toBe(200);
  const result = (await response.json()) as ChatWriteResponse;
  expect(result.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    active_windows: [],
    ask_only: false,
  });
  expect(
    compileParticipation({
      global: f.configStore.current().config.telegram.participation,
      chat: f.configStore.current().config.telegram.chats[1]?.participation,
      timezone: 'UTC',
    })?.gated,
  ).toBe(true);

  const g = await fixture((config) => {
    config.telegram.chats[1]!.participation = {};
  });
  const before = compileParticipation({
    global: g.configStore.current().config.telegram.participation,
    chat: g.configStore.current().config.telegram.chats[1]?.participation,
    timezone: 'UTC',
  });
  expect(before?.gated).toBe(true);
  const cancelled = await g.write(
    '/chats/-100100/participation',
    'PUT',
    { active_windows: null, trigger_keywords: ['Wake'] },
    (await g.view()).revision,
  );
  expect(cancelled.status).toBe(200);
  const cancelledBody = (await cancelled.json()) as ChatWriteResponse;
  expect(cancelledBody.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({
    trigger_keywords: ['Wake'],
  });
  const after = compileParticipation({
    global: g.configStore.current().config.telegram.participation,
    chat: g.configStore.current().config.telegram.chats[1]?.participation,
    timezone: 'UTC',
  });
  expect(after?.gated).toBe(false);
});

test('switching an empty Chat participation to explicit-only does not materialize gating fields', async () => {
  const f = await fixture((config) => {
    config.telegram.chats[1]!.participation = {};
  });
  const response = await f.write('/chats/-100100/participation', 'PUT', { ask_only: true }, (await f.view()).revision);
  expect(response.status).toBe(200);
  const result = (await response.json()) as ChatWriteResponse;
  const saved = result.items.find((item) => item.id === '-100100')?.saved?.participation;
  expect(saved).toEqual({ ask_only: true });
  const fileParticipation = (await loadConfig(f.path)).fileConfig.telegram?.chats[1]?.participation;
  expect(fileParticipation).toEqual({ ask_only: true });
  expect(fileParticipation).not.toHaveProperty('active_windows');
  expect(fileParticipation).not.toHaveProperty('attention_window_seconds');
});

test('clearing keywords on an empty Chat participation is a no-op that keeps the gate', async () => {
  const f = await fixture((config) => {
    config.telegram.chats[1]!.participation = {};
  });
  const bytes = await readFile(f.path, 'utf8');
  for (const body of [{ trigger_keywords: [] }, { trigger_keywords: null }] as const) {
    const response = await f.write('/chats/-100100/participation', 'PUT', body, (await f.view()).revision);
    expect(response.status).toBe(200);
    const result = (await response.json()) as ChatWriteResponse;
    expect(result.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({});
    expect(await readFile(f.path, 'utf8')).toBe(bytes);
  }
});

test('active_windows: null removes an empty Chat participation gate while keyword clears stay no-ops', async () => {
  const f = await fixture((config) => {
    config.telegram.chats[1]!.participation = {};
  });
  expect(
    compileParticipation({
      global: f.configStore.current().config.telegram.participation,
      chat: f.configStore.current().config.telegram.chats[1]?.participation,
      timezone: 'UTC',
    })?.gated,
  ).toBe(true);
  const cleared = await f.write(
    '/chats/-100100/participation',
    'PUT',
    { active_windows: null },
    (await f.view()).revision,
  );
  expect(cleared.status).toBe(200);
  const clearedBody = (await cleared.json()) as ChatWriteResponse;
  expect(clearedBody.items.find((item) => item.id === '-100100')?.saved?.participation).toBeNull();
  expect((await loadConfig(f.path)).fileConfig.telegram?.chats[1]).not.toHaveProperty('participation');
  expect(
    compileParticipation({
      global: f.configStore.current().config.telegram.participation,
      chat: f.configStore.current().config.telegram.chats[1]?.participation,
      timezone: 'UTC',
    })?.gated ?? false,
  ).toBe(false);

  const g = await fixture((config) => {
    config.telegram.chats[1]!.participation = {};
  });
  const bytes = await readFile(g.path, 'utf8');
  const noop = await g.write(
    '/chats/-100100/participation',
    'PUT',
    { trigger_keywords: null },
    (await g.view()).revision,
  );
  expect(noop.status).toBe(200);
  const noopBody = (await noop.json()) as ChatWriteResponse;
  expect(noopBody.items.find((item) => item.id === '-100100')?.saved?.participation).toEqual({});
  expect(await readFile(g.path, 'utf8')).toBe(bytes);
});

test('per-Chat participation accepts a keyword list larger than the default 8 KiB body limit', async () => {
  const f = await fixture();
  const { revision } = await f.view();
  const keywords = Array.from({ length: 1_200 }, (_, index) => `kw-${String(index).padStart(4, '0')}`);
  const bodyText = JSON.stringify({ trigger_keywords: keywords });
  expect(Buffer.byteLength(bodyText)).toBeGreaterThan(8_192);
  expect(Buffer.byteLength(bodyText)).toBeLessThan(64 * 1_024);
  const response = await f.write('/chats/-100100/participation', 'PUT', { trigger_keywords: keywords }, revision);
  expect(response.status).toBe(200);
  const result = (await response.json()) as ChatWriteResponse;
  expect(result.items.find((item) => item.id === '-100100')?.saved?.participation?.trigger_keywords).toEqual(keywords);
  expect((await loadConfig(f.path)).fileConfig.telegram?.chats[1]?.participation?.trigger_keywords).toEqual(keywords);
});
