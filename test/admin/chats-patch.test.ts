/**
 * `PATCH /api/chats/:id` — the combined write the Chat options page uses. Every
 * part reuses the single-route parser and edit builder, all parts are validated
 * before anything is written, and the whole request is one revision-checked
 * write that applies once.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import type { ChatWriteResponse } from '../../apps/admin-next/src/lib/api/chats.ts';
import { TEST_DISCORD_CHANNEL_ID, withDiscordSection } from '../fixtures/discord-config.ts';
import { fixture, inherited } from './chats-fixtures.ts';

test('one PATCH writes every part and applies the file once', async () => {
  const f = await fixture();
  const { revision } = await f.view();
  const apply = vi.spyOn(f.reloader, 'writeAndApply');
  const response = await f.write(
    '/chats/-100100',
    'PATCH',
    {
      settings: { ...inherited, topic_ids: ['12'], thinking_level: 'high' },
      participation: { active_windows: [{ start: '09:00', end: '18:00' }], trigger_keywords: ['值班'] },
      group_memory: { enabled: true, idle_minutes: 45 },
      mcp: { mode: 'none' },
    },
    revision,
  );
  expect(response.status).toBe(200);
  expect(apply).toHaveBeenCalledTimes(1);
  const result = (await response.json()) as ChatWriteResponse;
  expect(result.apply.applied).toEqual(
    expect.arrayContaining([
      'telegram.chats[-100100].thinking_level',
      'telegram.chats[-100100].participation',
      'telegram.chats[-100100].group_memory',
      'telegram.chats[-100100].mcp',
    ]),
  );
  const row = result.items.find((chat) => chat.id === '-100100');
  expect(row?.saved).toMatchObject({
    topic_ids: ['12'],
    thinking_level: 'high',
    participation: { active_windows: [{ start: '09:00', end: '18:00' }], trigger_keywords: ['值班'] },
    group_memory: { enabled: true, idle_minutes: 45 },
    mcp: [],
  });
  // Hot: the running configuration already holds every part.
  const active = f.configStore.current().config.telegram.chats.find((chat) => chat.id === -100100);
  expect(active).toMatchObject({ thinking_level: 'high', group_memory: { enabled: true, idle_minutes: 45 } });
});

test('an invalid part writes nothing and changes nothing', async () => {
  const f = await fixture();
  const { revision } = await f.view();
  const before = await readFile(f.path, 'utf8');
  const active = f.configStore.current();
  // A valid settings part beside an empty active window: the whole request is refused.
  const emptyWindow = await f.write(
    '/chats/-100100',
    'PATCH',
    {
      settings: { ...inherited, topic_ids: ['12'], thinking_level: 'high' },
      participation: { active_windows: [{ start: '09:00', end: '09:00' }] },
    },
    revision,
  );
  expect(emptyWindow.status).toBe(400);
  expect(await emptyWindow.json()).toMatchObject({ error: 'invalid_body' });
  expect(await readFile(f.path, 'utf8')).toBe(before);
  expect(f.configStore.current()).toBe(active);
  // An unknown MCP server alias fails the file's own semantics before the write.
  const badMcp = await f.write(
    '/chats/-100100',
    'PATCH',
    { settings: { ...inherited, topic_ids: ['12'] }, mcp: { mode: 'explicit', bindings: [{ server: 'nope' }] } },
    revision,
  );
  expect(badMcp.status).toBe(400);
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

test('a non-object part is a 400, never a crash', async () => {
  const f = await fixture();
  const { revision } = await f.view();
  const before = await readFile(f.path, 'utf8');
  for (const key of ['settings', 'participation', 'proactive_reply', 'decision_gate', 'group_memory', 'mcp']) {
    for (const value of [null, [], 'x', 7]) {
      const response = await f.write('/chats/-100100', 'PATCH', { [key]: value }, revision);
      expect(response.status, `${key}=${JSON.stringify(value)}`).toBe(400);
      expect(await response.json()).toMatchObject({ error: 'invalid_body' });
    }
  }
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

test('a stale revision is refused before any part is parsed', async () => {
  const f = await fixture();
  const { revision } = await f.view();
  const before = await readFile(f.path, 'utf8');
  const stale = await f.write(
    '/chats/-100100',
    'PATCH',
    { settings: { ...inherited, topic_ids: ['12'], thinking_level: 'high' } },
    'stale',
  );
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: 'config_conflict' });
  expect(await readFile(f.path, 'utf8')).toBe(before);
  expect(revision).toMatch(/^[0-9a-f]{64}$/);
});

test('unknown keys, an empty body and a stray abort_running are refused', async () => {
  const f = await fixture();
  const { revision } = await f.view();
  const before = await readFile(f.path, 'utf8');
  const bodies: readonly unknown[] = [
    {},
    { settings: { ...inherited, topic_ids: ['12'] }, nope: true },
    { abort_running: true },
    { abort_running: 'yes', settings: { ...inherited, topic_ids: ['12'] } },
    { settings: { ...inherited, topic_ids: ['12'], abort_running: true } },
    { settings: { ...inherited, topic_ids: ['12'], instructions_file: 'x.md' } },
  ];
  for (const body of bodies) {
    const response = await f.write('/chats/-100100', 'PATCH', body, revision);
    expect(response.status, JSON.stringify(body)).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_body' });
  }
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

test('a PATCH that changes nothing writes nothing', async () => {
  const f = await fixture();
  const { revision } = await f.view();
  const before = await readFile(f.path, 'utf8');
  const response = await f.write(
    '/chats/-100100',
    'PATCH',
    { settings: { topic_ids: ['12'], provider: null, model: null, thinking_level: null } },
    revision,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as ChatWriteResponse;
  expect(body.apply.applied).toEqual([]);
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

test('a Discord channel accepts participation but refuses the Telegram-only parts', async () => {
  const f = await fixture((config) => withDiscordSection(config));
  const view = async () => (await (await f.call('/chats?host=discord')).json()) as ChatWriteResponse;
  const send = async (body: unknown) => {
    const revision = (await view()).revision;
    const response = await f.call(`/chats/${TEST_DISCORD_CHANNEL_ID}?host=discord`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'if-match': revision },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const gate = await send({ decision_gate: { enabled: false } });
  expect(gate.status).toBe(400);
  expect(gate.body).toMatchObject({ error: 'invalid_host' });
  const proactive = await send({ proactive_reply: { mode: 'off' } });
  expect(proactive.status).toBe(400);
  expect(proactive.body).toMatchObject({ error: 'invalid_host' });
  const participation = await send({ participation: { at_only: true } });
  expect(participation.status).toBe(200);
  const channel = participation.body.items.find((chat: { id: string }) => chat.id === TEST_DISCORD_CHANNEL_ID);
  expect(channel.saved.participation).toEqual({ at_only: true });
});

test('a saved-but-not-applied write reports file_written and keeps the running snapshot', async () => {
  const f = await fixture();
  const active = f.configStore.current();
  f.validate.mockImplementation(() => {
    throw new Error('Cannot use model');
  });
  const response = await f.write(
    '/chats/-100100',
    'PATCH',
    { settings: { ...inherited, topic_ids: ['12'], thinking_level: 'high' }, group_memory: { enabled: true } },
    (await f.view()).revision,
  );
  expect(response.status).toBe(409);
  const body = (await response.json()) as { error: string; file_written?: boolean; message: string };
  expect(body).toMatchObject({ error: 'model_unusable', file_written: true });
  expect(body.message).toContain('config.jsonc was updated but not applied:');
  expect(f.configStore.current()).toBe(active);
  // The file holds the change even though the running configuration does not.
  const row = (await f.view()).items.find((chat) => chat.id === '-100100');
  expect(row?.saved?.thinking_level).toBe('high');
  expect(row?.active?.effective.thinking_level).toBe('low');
});
