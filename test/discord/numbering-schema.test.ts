/**
 * The numbering tables as migration 072 creates them, checked against the
 * Drizzle definitions the query layer uses, and the constraints the allocator
 * relies on: STRICT tables, cascading foreign keys, the counter's lower bound
 * and the one-number-per-Snowflake index.
 */
import { getTableConfig, SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { afterEach, expect, test } from 'vitest';
import { discordChatState, discordMessageNumbers } from '../../src/store/schema/index.ts';
import { type DiscordStoreFixture, openDiscordStore } from './store-fixtures.ts';

const open: DiscordStoreFixture[] = [];
afterEach(async () => {
  for (const fixture of open.splice(0)) {
    await fixture.close();
  }
});

const normalize = (text: string): string => text.replace(/["\s]/g, '').toLowerCase();

async function fixture(): Promise<DiscordStoreFixture> {
  const value = await openDiscordStore();
  open.push(value);
  return value;
}

test('both tables are STRICT with cascading foreign keys to chats', async () => {
  const f = await fixture();
  for (const table of ['discord_chat_state', 'discord_message_numbers']) {
    const listed = f.store.db
      .prepare<[string], { strict: bigint }>('SELECT strict FROM pragma_table_list WHERE name = ?')
      .get(table);
    expect(listed?.strict, `${table} is STRICT`).toBe(1n);
    const keys = f.store.db
      .prepare<[string], { table: string; from: string; on_delete: string }>(
        'SELECT "table", "from", on_delete FROM pragma_foreign_key_list(?)',
      )
      .all(table);
    expect(keys).toEqual([{ table: 'chats', from: 'chat_id', on_delete: 'CASCADE' }]);
  }
});

test('the Drizzle checks and indexes match the migrated DDL', async () => {
  const f = await fixture();
  const dialect = new SQLiteSyncDialect();
  for (const table of [discordChatState, discordMessageNumbers]) {
    const definition = getTableConfig(table);
    const ddl = f.store.db
      .prepare<[string], { sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(definition.name)?.sql;
    expect(ddl, `${definition.name} exists`).toBeDefined();
    expect(definition.checks).toHaveLength(ddl?.match(/\bCHECK\s*\(/gi)?.length ?? 0);
    for (const constraint of definition.checks) {
      expect(normalize(ddl ?? '')).toContain(normalize(`CHECK (${dialect.sqlToQuery(constraint.value).sql})`));
    }
    const actualIndexes = f.store.db
      .prepare<[string], { sql: string }>(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL",
      )
      .all(definition.name);
    expect(actualIndexes).toHaveLength(definition.indexes.length);
    for (const { config } of definition.indexes) {
      const columns = config.columns.map((column) => {
        if (!('name' in column)) {
          throw new Error('Discord numbering indexes must use named columns');
        }
        return column.name;
      });
      const expected = `CREATE ${config.unique ? 'UNIQUE ' : ''}INDEX ${config.name} ON ${definition.name}(${columns.join(', ')})`;
      expect(actualIndexes.map((index) => normalize(index.sql))).toContain(normalize(expected));
    }
  }
});

test('the counter cannot start below 1 and a number cannot be 0', async () => {
  const f = await fixture();
  const chat = f.chat(1122334455667788990n);
  expect(() =>
    f.store.db
      .prepare('INSERT INTO discord_chat_state(chat_id, guild_id, next_message_no) VALUES (?, ?, 0)')
      .run(chat, 1n),
  ).toThrow(/CHECK/);
  expect(() =>
    f.store.db
      .prepare('INSERT INTO discord_message_numbers(chat_id, message_no, discord_message_id) VALUES (?, 0, ?)')
      .run(chat, 5n),
  ).toThrow(/CHECK/);
});

test('a Snowflake and a number are each unique within a Chat', async () => {
  const f = await fixture();
  const chat = f.chat(1122334455667788990n);
  const insert = f.store.db.prepare(
    'INSERT INTO discord_message_numbers(chat_id, message_no, discord_message_id) VALUES (?, ?, ?)',
  );
  insert.run(chat, 1n, 1234567890123456789n);
  expect(() => insert.run(chat, 2n, 1234567890123456789n)).toThrow(/UNIQUE/);
  expect(() => insert.run(chat, 1n, 1234567890123456790n)).toThrow(/UNIQUE|PRIMARY/);
});

test('a numbering row cannot outlive or precede its Chat', async () => {
  const f = await fixture();
  expect(() =>
    f.store.db.prepare('INSERT INTO discord_chat_state(chat_id, guild_id) VALUES (?, ?)').run(424242n, 1n),
  ).toThrow(/FOREIGN KEY/);
});
