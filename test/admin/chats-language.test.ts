import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import type { FileConfig } from '../../src/platform/config/index.ts';
import { fixture, inherited } from './chats-fixtures.ts';

test('the Chats API saves, clears and preserves a Chat language override', async () => {
  const f = await fixture();
  const before = await f.view();
  expect(before.items.find((item) => item.id === '-100100')?.saved?.language).toBeNull();

  const base = { ...inherited, topic_ids: ['12'] };
  const saved = await f.write('/chats/-100100', 'PUT', { ...base, language: 'fr' }, before.revision);
  expect(saved.status).toBe(200);
  expect((await saved.json()) as { apply: { applied: string[]; restart_required: string[] } }).toMatchObject({
    apply: { applied: ['telegram.chats[-100100].language'], restart_required: [] },
  });
  const view = await f.view();
  expect(view.items.find((item) => item.id === '-100100')?.saved?.language).toBe('fr');
  expect(await readFile(f.path, 'utf8')).toContain('"language": "fr"');

  // Older clients that omit the field leave the stored language untouched.
  const omitted = await f.write('/chats/-100100', 'PUT', base, view.revision);
  expect(omitted.status).toBe(200);
  expect((await f.view()).items.find((item) => item.id === '-100100')?.saved?.language).toBe('fr');

  // Choosing the default writes null and removes the key from the file.
  const cleared = await f.write('/chats/-100100', 'PUT', { ...base, language: null }, (await f.view()).revision);
  expect(cleared.status).toBe(200);
  expect((await f.view()).items.find((item) => item.id === '-100100')?.saved?.language).toBeNull();
  const file = JSON.parse(await readFile(f.path, 'utf8')) as FileConfig;
  expect(file.telegram?.chats.find((chat) => chat.id === -100100)).not.toHaveProperty('language');

  // An unsupported code never reaches the file.
  const original = await readFile(f.path, 'utf8');
  const invalid = await f.write('/chats/-100100', 'PUT', { ...base, language: 'pt-BR' }, (await f.view()).revision);
  expect(invalid.status).toBe(400);
  expect(((await invalid.json()) as { error: string }).error).toBe('invalid_body');
  expect(await readFile(f.path, 'utf8')).toBe(original);
});

test('creating a Chat accepts the optional language and omits it for the default', async () => {
  const f = await fixture();
  const created = await f.write(
    '/chats',
    'POST',
    { id: '555555', ...inherited, language: 'ja' },
    (await f.view()).revision,
  );
  expect(created.status).toBe(200);
  expect((await f.view()).items.find((item) => item.id === '555555')?.saved?.language).toBe('ja');

  const defaulted = await f.write(
    '/chats',
    'POST',
    { id: '666666', ...inherited, language: null },
    (await f.view()).revision,
  );
  expect(defaulted.status).toBe(200);
  const file = JSON.parse(await readFile(f.path, 'utf8')) as FileConfig;
  expect(file.telegram?.chats.find((chat) => chat.id === 555555)?.language).toBe('ja');
  expect(file.telegram?.chats.find((chat) => chat.id === 666666)).not.toHaveProperty('language');
});

test('a Discord channel language is written under the Discord section only', async () => {
  const f = await fixture((config) => {
    (config as unknown as { discord: unknown }).discord = {
      token: { jar: 'discord' },
      process_bot_messages: false,
      bucket_window_seconds: 15,
      chats: [{ id: '1122334455667788990' }],
    };
  });
  const discordView = async () =>
    (await (await f.call('/chats?host=discord')).json()) as {
      revision: string;
      items: { id: string; saved: { language: string | null } | null }[];
    };
  const write = (body: unknown, revision: string) =>
    f.write('/chats/1122334455667788990?host=discord', 'PUT', body, revision);
  const nulls = { provider: null, model: null, thinking_level: null };
  const saved = await write({ ...nulls, language: 'ko' }, (await discordView()).revision);
  expect(saved.status).toBe(200);
  expect((await discordView()).items[0]?.saved?.language).toBe('ko');
  const file = JSON.parse(await readFile(f.path, 'utf8')) as Record<string, any>;
  expect(file.discord.chats[0].language).toBe('ko');
  expect(file.telegram.chats.some((chat: Record<string, any>) => chat.language !== undefined)).toBe(false);
  const cleared = await write({ ...nulls, language: null }, (await discordView()).revision);
  expect(cleared.status).toBe(200);
  expect((await discordView()).items[0]?.saved?.language).toBeNull();
  expect(file.discord.chats[0]).toBeDefined();
  const invalid = await write({ ...nulls, language: 'xx' }, (await discordView()).revision);
  expect(invalid.status).toBe(400);
});
