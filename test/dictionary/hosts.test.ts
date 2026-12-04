/**
 * A group dictionary belongs to one chat of one host. Two hosts may hand out
 * the same number as a chat id, and the database cannot tell their chats apart
 * by that number alone, so every read and write carries the host.
 */
import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { createDictionaryTools, type DictionaryDraft } from '../../src/plugins/dictionary/tools.ts';
import { DictionaryStore } from '../../src/plugins/dictionary/store.ts';
import { dictionaryEntries, toolCalls } from '../../src/store/schema/index.ts';
import { fixture } from './fixtures.ts';

/** A number both hosts could hand out: far above 2^53, so a float round trip would show. */
const SHARED_NUMBER = 1122334455667788990n;

const group = (
  hostKind: 'telegram' | 'discord',
  chatId: bigint,
  term: string,
  definition: string,
): DictionaryDraft => ({
  term,
  definition,
  aliases: [],
  scope: 'group',
  hostKind,
  chatId,
  enabled: true,
});

test('entries of one chat id are not shared with the same id on another host', async () => {
  const { store } = await fixture();
  try {
    const dictionary = new DictionaryStore(store.orm);
    const everyone = dictionary.create({
      term: 'gg',
      definition: 'global',
      aliases: [],
      scope: 'global',
      hostKind: null,
      chatId: null,
      enabled: true,
    });
    const telegram = dictionary.create(group('telegram', SHARED_NUMBER, 'wu', 'the Telegram group joke'));
    const discord = dictionary.create(group('discord', SHARED_NUMBER, 'wu', 'the Discord channel joke'));

    // The effective dictionary is the globals plus this host's own chat, never the other host's.
    expect(dictionary.effective('telegram', SHARED_NUMBER).map((entry) => entry.id)).toEqual([
      everyone.id,
      telegram.id,
    ]);
    expect(dictionary.effective('discord', SHARED_NUMBER).map((entry) => entry.id)).toEqual([everyone.id, discord.id]);
    expect(
      dictionary.list({ scope: 'group', hostKind: 'discord', chatId: SHARED_NUMBER }).map((entry) => entry.id),
    ).toEqual([discord.id]);
    expect(
      dictionary.list({ scope: 'group', hostKind: 'telegram', chatId: SHARED_NUMBER }).map((entry) => entry.id),
    ).toEqual([telegram.id]);
    // The host is stored with the entry, the Snowflake exactly, and a global entry has neither.
    expect(
      store.orm
        .select({ id: dictionaryEntries.id, host: dictionaryEntries.hostKind, chat: dictionaryEntries.chatId })
        .from(dictionaryEntries)
        .orderBy(dictionaryEntries.id)
        .all()
        .toSorted((left, right) => left.id.localeCompare(right.id)),
    ).toEqual(
      [
        { id: everyone.id, host: null, chat: null },
        { id: telegram.id, host: 'telegram', chat: SHARED_NUMBER },
        { id: discord.id, host: 'discord', chat: SHARED_NUMBER },
      ].toSorted((left, right) => left.id.localeCompare(right.id)),
    );
  } finally {
    store.close();
  }
});

test('a migrated Telegram chat inherits its predecessor, and a Discord chat never follows chat_migrations', async () => {
  const { store } = await fixture();
  try {
    const dictionary = new DictionaryStore(store.orm);
    const OLD = 111n;
    const NEW = 222n;
    const telegramOld = dictionary.create(group('telegram', OLD, 'old', 'written before the migration'));
    const discordOld = dictionary.create(group('discord', OLD, 'old', 'a Discord channel that happens to be 111'));
    store.db
      .prepare(
        "INSERT INTO chat_migrations(old_chat_id, new_chat_id, received_at) VALUES (?, ?, '2026-01-01T00:00:00.000Z')",
      )
      .run(OLD, NEW);

    expect(dictionary.effective('telegram', NEW).map((entry) => entry.id)).toEqual([telegramOld.id]);
    // The same two numbers on Discord are two unrelated channels: a Snowflake never migrates.
    expect(dictionary.effective('discord', NEW)).toEqual([]);
    expect(dictionary.effective('discord', OLD).map((entry) => entry.id)).toEqual([discordOld.id]);
  } finally {
    store.close();
  }
});

test('the dictionary tools work inside their own host and never reach the entries of the other', async () => {
  const { store, invocationId } = await fixture();
  try {
    const dictionary = new DictionaryStore(store.orm);
    const telegramEntry = dictionary.create(group('telegram', SHARED_NUMBER, 'wu', 'telegram only'));
    const tools = createDictionaryTools({
      store: dictionary,
      orm: store.orm,
      invocationId,
      hostKind: 'discord',
      chatId: SHARED_NUMBER,
      privateChat: false,
    });
    const run = async (name: string, toolCallId: string, input: Record<string, unknown>) => {
      const tool = tools.find((candidate) => candidate.name === name);
      if (tool === undefined) {
        throw new Error(`missing tool ${name}`);
      }
      const result = await tool.execute(toolCallId, input as never, new AbortController().signal);
      return result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    };

    const saved = await run('add_dictionary_entry', 'call-add', { term: 'wu', definition: 'discord only' });
    const id = /dic_[a-f0-9]{32}/.exec(saved)?.[0] ?? '';
    expect(
      store.orm
        .select({ host: dictionaryEntries.hostKind, chat: dictionaryEntries.chatId, scope: dictionaryEntries.scope })
        .from(dictionaryEntries)
        .where(eq(dictionaryEntries.id, id))
        .get(),
    ).toEqual({ host: 'discord', chat: SHARED_NUMBER, scope: 'group' });
    // No conflict is reported against the Telegram entry: it is not in this dictionary.
    expect(saved).not.toContain('already exist');

    const lookup = JSON.parse(await run('lookup_dictionary', 'call-lookup', { terms: ['wu'] })) as {
      entries: { id: string }[];
    };
    expect(lookup.entries.map((entry) => entry.id)).toEqual([id]);

    // Another host's entry of the same chat id is another chat's entry: it cannot be changed from here.
    await expect(
      run('update_dictionary_entry', 'call-foreign', { id: telegramEntry.id, term: 'wu', definition: 'hijacked' }),
    ).rejects.toThrow('is not owned by this chat');
    expect(dictionary.get(telegramEntry.id)?.definition).toBe('telegram only');

    expect(
      store.orm
        .select({ name: toolCalls.toolName, state: toolCalls.state, code: toolCalls.errorCode })
        .from(toolCalls)
        .where(eq(toolCalls.invocationId, invocationId))
        .orderBy(toolCalls.id)
        .all(),
    ).toEqual([
      { name: 'add_dictionary_entry', state: 'success', code: null },
      { name: 'lookup_dictionary', state: 'success', code: null },
      { name: 'update_dictionary_entry', state: 'error', code: 'group_scope_required' },
    ]);
  } finally {
    store.close();
  }
});
