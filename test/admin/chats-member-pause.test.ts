/** The Chats API opens `/pause` to a group's members and closes it again, without leaving a second spelling of off. */
import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import type { FileConfig } from '../../src/platform/config/index.ts';
import { fixture, inherited } from './chats-fixtures.ts';

const GROUP = '-100100';
const CHANNEL = '1122334455667788990';
const body = { ...inherited, topic_ids: ['12'] };

interface PauseView {
  readonly revision: string;
  readonly items: readonly {
    readonly id: string;
    readonly saved: { readonly pause_by_members: unknown } | null;
    readonly active: { readonly pause_by_members: unknown } | null;
  }[];
}

function client(f: Awaited<ReturnType<typeof fixture>>, id: string, host = 'telegram') {
  const view = async () => (await (await f.call(`/chats?host=${host}`)).json()) as PauseView;
  return {
    view,
    item: async () => (await view()).items.find((entry) => entry.id === id),
    write: async (method: string, value: unknown) =>
      f.write(`/chats/${id}?host=${host}`, method, value, (await view()).revision),
    entry: async (section: 'telegram' | 'discord') => {
      const file = JSON.parse(await readFile(f.path, 'utf8')) as FileConfig;
      return (file[section]?.chats ?? []).find((chat) => String(chat.id) === id);
    },
  };
}

test('PUT opens and closes /pause, applies at once and keeps an omitted value', async () => {
  const f = await fixture();
  const group = client(f, GROUP);
  expect((await group.item())?.saved?.pause_by_members).toBe(false);

  const opened = await group.write('PUT', { ...body, pause_by_members: true });
  expect(opened.status).toBe(200);
  expect(await opened.json()).toMatchObject({
    apply: { applied: [`telegram.chats[${GROUP}].pause_by_members`], restart_required: [] },
  });
  expect(await group.item()).toMatchObject({
    saved: { pause_by_members: true },
    active: { pause_by_members: true },
  });

  // Clients written before the field leave it alone.
  expect((await group.write('PUT', body)).status).toBe(200);
  expect((await group.item())?.saved?.pause_by_members).toBe(true);

  expect((await group.write('PUT', { ...body, pause_by_members: false })).status).toBe(200);
  expect(await group.item()).toMatchObject({
    saved: { pause_by_members: false },
    active: { pause_by_members: false },
  });
  expect(await group.entry('telegram')).not.toHaveProperty('pause_by_members');

  // Saving the default again changes nothing in the file.
  const before = await readFile(f.path, 'utf8');
  expect((await group.write('PUT', { ...body, pause_by_members: false })).status).toBe(200);
  expect(await readFile(f.path, 'utf8')).toBe(before);
});

test('the combined PATCH writes it next to another part, and a Discord channel has it too', async () => {
  const f = await fixture((config) => {
    (config as unknown as { discord: unknown }).discord = {
      token: { jar: 'discord' },
      process_bot_messages: false,
      bucket_window_seconds: 15,
      chats: [{ id: CHANNEL }],
    };
  });
  const group = client(f, GROUP);
  const patched = await group.write('PATCH', {
    settings: { ...body, pause_by_members: true },
    group_memory: { enabled: true },
  });
  expect(patched.status).toBe(200);
  expect(await group.entry('telegram')).toMatchObject({ pause_by_members: true, group_memory: { enabled: true } });

  const channel = client(f, CHANNEL, 'discord');
  expect((await channel.item())?.saved?.pause_by_members).toBe(false);
  expect((await channel.write('PATCH', { settings: { ...inherited, pause_by_members: true } })).status).toBe(400);
  const settings = { provider: null, model: null, thinking_level: null, pause_by_members: true };
  expect((await channel.write('PATCH', { settings })).status).toBe(200);
  expect((await channel.item())?.active?.pause_by_members).toBe(true);
  expect(await channel.entry('discord')).toMatchObject({ pause_by_members: true });
});

test('a new group can start with /pause open', async () => {
  const f = await fixture();
  const created = await f.write(
    '/chats',
    'POST',
    { id: '-100555', ...inherited, pause_by_members: true },
    (await f.view()).revision,
  );
  expect(created.status).toBe(200);
  expect(await client(f, '-100555').entry('telegram')).toMatchObject({ pause_by_members: true });
});

test('a private chat and a value that is not a boolean are refused before the file is touched', async () => {
  const f = await fixture();
  const created = await f.write('/chats', 'POST', { id: '555555', ...inherited }, (await f.view()).revision);
  expect(created.status).toBe(200);
  const before = await readFile(f.path, 'utf8');
  const chat = client(f, '555555');
  const refused = await chat.write('PUT', { ...inherited, pause_by_members: true });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({
    error: 'invalid_body',
    message: 'Private chats cannot open /pause to members',
  });
  const createdOpen = await f.write(
    '/chats',
    'POST',
    { id: '666666', ...inherited, pause_by_members: true },
    (await f.view()).revision,
  );
  expect(createdOpen.status).toBe(400);
  for (const value of ['yes', 1, null]) {
    expect((await client(f, GROUP).write('PUT', { ...body, pause_by_members: value })).status, String(value)).toBe(400);
  }
  expect(await readFile(f.path, 'utf8')).toBe(before);
  // The panel sends the switch of every Chat it saves; off is fine in a private one.
  expect((await chat.write('PUT', { ...inherited, pause_by_members: false })).status).toBe(200);
});
