/**
 * The bot admin whitelist of a Discord deployment: `?host=discord` says the
 * write lands in `discord.admins`, a user ID is a Snowflake string the whole way
 * (the body, the URL, the file and the response), the list is hot-applied to the
 * command gate, and Telegram's whitelist keeps the shape every older client reads.
 */
import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { hostIntakeSettings } from '../../src/platform/config/projection.ts';
import { TEST_DISCORD_ADMIN_ID, withDiscordSection } from '../fixtures/discord-config.ts';
import { fixture } from './chats-fixtures.ts';

/** Above 2^53: a Snowflake read as a number would come back with other last digits. */
const NEW_ADMIN = '1122334455667788993';

async function discordPanel() {
  const f = await fixture((config) => {
    config.telegram.admins = [7];
    withDiscordSection(config);
  });
  const list = async (host?: string) => {
    const response = await f.call(host === undefined ? '/admins' : `/admins?host=${host}`);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const write = async (route: string, method: string, body?: unknown) => {
    const revision = (await list('discord')).body.revision as string;
    const response = await f.call(route, {
      method,
      headers: { 'content-type': 'application/json', 'if-match': revision },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const file = async () =>
    JSON.parse(await readFile(f.path, 'utf8')) as {
      telegram: { admins?: number[] };
      discord: { admins?: string[] };
    };
  const gate = () => hostIntakeSettings(f.configStore.current().config, 'discord').admins;
  return { f, list, write, file, gate };
}

test('GET /admins lists one host: Discord user IDs as strings, Telegram unchanged by default', async () => {
  const { list } = await discordPanel();

  const discord = await list('discord');
  expect(discord.status).toBe(200);
  expect(discord.body.items).toEqual([{ discord_user_id: TEST_DISCORD_ADMIN_ID }]);
  expect(typeof discord.body.revision).toBe('string');

  // A client that names no host reads Telegram's list in the shape it always had.
  const telegram = await list();
  expect(telegram.body.items).toEqual([{ telegram_user_id: '7' }]);
  expect((await list('telegram')).body.items).toEqual(telegram.body.items);
  // A Playground room has no bot admins.
  const playground = await list('playground');
  expect(playground.status).toBe(400);
  expect(playground.body.error).toBe('invalid_host');
});

test('POST and DELETE write discord.admins with exact strings and hot-apply them to the command gate', async () => {
  const { list, write, file, gate } = await discordPanel();

  const added = await write('/admins?host=discord', 'POST', { discord_user_id: NEW_ADMIN });
  expect(added.status).toBe(200);
  expect(added.body.items).toEqual([{ discord_user_id: TEST_DISCORD_ADMIN_ID }, { discord_user_id: NEW_ADMIN }]);
  expect(added.body.apply.applied).toContain('discord.admins');
  // The file keeps the exact digits as a string; Telegram's whitelist is untouched.
  const afterAdd = await file();
  expect(afterAdd.discord.admins).toEqual([TEST_DISCORD_ADMIN_ID, NEW_ADMIN]);
  expect(afterAdd.telegram.admins).toEqual([7]);
  // Hot: the gate the slash commands consult already sees the new admin.
  expect(gate()).toEqual([BigInt(TEST_DISCORD_ADMIN_ID), BigInt(NEW_ADMIN)]);

  // Adding an admin twice changes nothing and writes nothing.
  const again = await write('/admins?host=discord', 'POST', { discord_user_id: NEW_ADMIN });
  expect(again.status).toBe(200);
  expect(again.body.items).toEqual(added.body.items);
  expect(again.body.apply.applied).toEqual([]);

  const removed = await write(`/admins/${TEST_DISCORD_ADMIN_ID}?host=discord`, 'DELETE');
  expect(removed.status).toBe(200);
  expect(removed.body.items).toEqual([{ discord_user_id: NEW_ADMIN }]);
  expect((await file()).discord.admins).toEqual([NEW_ADMIN]);
  expect(gate()).toEqual([BigInt(NEW_ADMIN)]);
  expect((await list()).body.items).toEqual([{ telegram_user_id: '7' }]);

  const missing = await write(`/admins/${TEST_DISCORD_ADMIN_ID}?host=discord`, 'DELETE');
  expect(missing.status).toBe(404);
  expect(missing.body.error).toBe('not_found');
});

test('a malformed Discord user ID never reaches the file', async () => {
  const { f, write } = await discordPanel();
  const text = await readFile(f.path, 'utf8');

  const bad = async (body: unknown) => (await write('/admins?host=discord', 'POST', body)).body.error;
  // A JSON number is refused whatever its value: written as a literal it would already have rounded.
  expect(await bad({ discord_user_id: 1_122_334_455_667_788 })).toBe('invalid_discord_user_id');
  expect(await bad({ discord_user_id: '123' })).toBe('invalid_discord_user_id');
  // Past the signed 64-bit range the store and the gate compare in.
  expect(await bad({ discord_user_id: '99999999999999999999' })).toBe('invalid_discord_user_id');
  // Telegram's field is not Discord's.
  expect(await bad({ telegram_user_id: 99 })).toBe('invalid_discord_user_id');
  const telegramShaped = await write('/admins/7?host=discord', 'DELETE');
  expect(telegramShaped.status).toBe(400);
  expect(telegramShaped.body.error).toBe('invalid_discord_user_id');

  expect(await readFile(f.path, 'utf8')).toBe(text);
});
