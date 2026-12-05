/**
 * The dictionary's Admin routes for a deployment with Telegram and Discord:
 * a group entry names its host, the chat id travels as a string (a Snowflake
 * does not survive being a number), the chat picker lists both hosts, and the
 * injection-mode override is written into the host's own section.
 */
import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { dictionaryEntries } from '../../src/store/schema/index.ts';
import { fixture } from '../admin/chats-fixtures.ts';
import { TEST_DISCORD_CHANNEL_ID, withDiscordSection } from '../fixtures/discord-config.ts';
import { seedDiscordChat } from '../fixtures/discord-seed.ts';
import { seedChat } from '../memo/fixtures.ts';
import { draftBody } from './fixtures.ts';

const CHANNEL = BigInt(TEST_DISCORD_CHANNEL_ID);

async function twoHosts() {
  const f = await fixture((config) => withDiscordSection(config));
  seedChat(f.store, -100100n);
  seedDiscordChat(f.store.orm, CHANNEL, 'general');
  const post = (body: unknown) =>
    f.call('/dictionary', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { f, post };
}

interface EntryView {
  id: string;
  scope: string;
  host_kind: string | null;
  chat_id: string | null;
  revision: string;
}

test('the chat picker lists the stored chats of both hosts with their host and exact ids', async () => {
  const { f } = await twoHosts();
  const picker = (await (await f.call('/dictionary/chats')).json()) as {
    items: { id: string; host_kind: string; title: string | null; type: string }[];
  };
  expect(picker.items).toEqual(
    expect.arrayContaining([
      { id: TEST_DISCORD_CHANNEL_ID, host_kind: 'discord', title: 'general', type: 'group' },
      expect.objectContaining({ id: '-100100', host_kind: 'telegram' }),
    ]),
  );
  expect(picker.items).toHaveLength(2);
});

test('a group entry is written for the named host, and a client that names none gets Telegram', async () => {
  const { f, post } = await twoHosts();
  const discord = await post(
    draftBody('wuwu', { scope: 'group', host_kind: 'discord', chat_id: TEST_DISCORD_CHANNEL_ID }),
  );
  expect(discord.status).toBe(200);
  const created = (await discord.json()) as EntryView;
  expect(created).toMatchObject({ scope: 'group', host_kind: 'discord', chat_id: TEST_DISCORD_CHANNEL_ID });
  // Stored as the host plus the integer the Snowflake really is.
  expect(
    f.store.orm
      .select({ host: dictionaryEntries.hostKind, chat: dictionaryEntries.chatId })
      .from(dictionaryEntries)
      .where(eq(dictionaryEntries.id, created.id))
      .get(),
  ).toEqual({ host: 'discord', chat: CHANNEL });

  const legacy = await post(draftBody('old-client', { scope: 'group', chat_id: '-100100' }));
  expect(legacy.status).toBe(200);
  expect(((await legacy.json()) as EntryView).host_kind).toBe('telegram');

  const global = await post(draftBody('gg'));
  expect((await global.json()) as EntryView).toMatchObject({ scope: 'global', host_kind: null, chat_id: null });
});

test('the host and the chat id have to agree, and a global entry names neither', async () => {
  const { f, post } = await twoHosts();
  const refused = async (overrides: Record<string, unknown>) => {
    const response = await post(draftBody('x', overrides));
    expect(response.status).toBe(400);
  };
  // A Telegram-sized id is no Snowflake, and a Snowflake is no Telegram chat id.
  await refused({ scope: 'group', host_kind: 'discord', chat_id: '-100100' });
  await refused({ scope: 'group', host_kind: 'discord', chat_id: '12345' });
  await refused({ scope: 'group', host_kind: 'telegram', chat_id: TEST_DISCORD_CHANNEL_ID });
  await refused({ scope: 'group', host_kind: 'playground', chat_id: '12345' });
  await refused({ scope: 'global', host_kind: 'discord' });
  await refused({ scope: 'group', host_kind: 'discord', chat_id: null });
  expect(f.store.orm.select().from(dictionaryEntries).all()).toEqual([]);
});

test('listing and exporting a group dictionary is scoped to its host', async () => {
  const { f, post } = await twoHosts();
  await post(draftBody('tg-term', { scope: 'group', chat_id: '-100100' }));
  await post(draftBody('dc-term', { scope: 'group', host_kind: 'discord', chat_id: TEST_DISCORD_CHANNEL_ID }));
  const terms = async (query: string) =>
    (
      (await (await f.call(`/dictionary?scope=group&${query}`)).json()) as {
        items: { term: string; host_kind: string }[];
      }
    ).items.map((item) => [item.host_kind, item.term]);
  expect(await terms('chat=-100100')).toEqual([['telegram', 'tg-term']]);
  expect(await terms(`chat=${TEST_DISCORD_CHANNEL_ID}&host=discord`)).toEqual([['discord', 'dc-term']]);
  // The Snowflake without its host is read as a Telegram chat id, which it cannot be.
  expect((await f.call(`/dictionary?scope=group&chat=${TEST_DISCORD_CHANNEL_ID}`)).status).toBe(400);

  const exported = await f.call(
    `/dictionary/export?scope=group&host=discord&chat=${TEST_DISCORD_CHANNEL_ID}&format=jsonl`,
  );
  expect(exported.status).toBe(200);
  const text = await exported.text();
  expect(text).toContain('dc-term');
  expect(text).not.toContain('tg-term');
});

test('the injection mode of a Discord channel is written into the discord section', async () => {
  const { f } = await twoHosts();
  const settings = async () =>
    (await (await f.call(`/dictionary/settings?host=discord&chat=${TEST_DISCORD_CHANNEL_ID}`)).json()) as {
      revision: string;
      override_mode: string | null;
      effective_mode: string;
    };
  const before = await settings();
  expect(before).toMatchObject({ override_mode: null, effective_mode: 'on_demand' });
  const written = await f.call(`/dictionary/settings?host=discord&chat=${TEST_DISCORD_CHANNEL_ID}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'if-match': before.revision },
    body: JSON.stringify({ injection_mode: 'aggressive' }),
  });
  expect(written.status).toBe(200);
  expect(await written.json()).toMatchObject({ override_mode: 'aggressive', effective_mode: 'aggressive' });
  const file = JSON.parse(await readFile(f.path, 'utf8')) as {
    telegram: { chats: { dictionary_injection_mode?: string }[] };
    discord: { chats: { id: string; dictionary_injection_mode?: string }[] };
  };
  expect(file.discord.chats[0]).toMatchObject({ id: TEST_DISCORD_CHANNEL_ID, dictionary_injection_mode: 'aggressive' });
  expect(file.telegram.chats.every((chat) => chat.dictionary_injection_mode === undefined)).toBe(true);

  // A channel the file does not list is not configured.
  const missing = await f.call('/dictionary/settings?host=discord&chat=1122334455667788991', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'if-match': (await settings()).revision },
    body: JSON.stringify({ injection_mode: 'off' }),
  });
  expect(missing.status).toBe(404);
});
