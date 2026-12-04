/**
 * A client written before Discord existed keeps getting the answers it always
 * got: the chat ids of its own host are read the way each endpoint always read
 * them (the same accepted values, the same error codes and words), and only
 * another host's ids are read as Snowflakes. A `host` without the chat it
 * qualifies is refused instead of quietly meaning something else.
 */
import { expect, test } from 'vitest';
import { TEST_DISCORD_CHANNEL_ID, withDiscordSection } from '../fixtures/discord-config.ts';
import { fixture } from './chats-fixtures.ts';

async function panel() {
  const f = await fixture((config) => withDiscordSection(config));
  const get = async (path: string) => {
    const response = await f.call(path);
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const put = async (path: string, body: unknown) => {
    const revision = ((await (await f.call('/chats')).json()) as { revision: string }).revision;
    const response = await f.call(path, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': revision },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return { f, get, put };
}

test('list filters keep reading a Telegram chat id as any signed 64-bit integer, and a Snowflake only under its host', async () => {
  const { get } = await panel();

  for (const path of ['/group-memories', '/group-memories/runs', '/alarms']) {
    // What the listings always accepted: zero, leading zeros, a long id. None of them is an error.
    for (const chat of ['0', '007', '-0100100', '9223372036854775807']) {
      const answer = await get(`${path}?chat=${chat}`);
      expect({ path, chat, status: answer.status }).toEqual({ path, chat, status: 200 });
    }
    // What was never an id still is not one, with the words the endpoint always used.
    const malformed = await get(`${path}?chat=abc`);
    expect({ path, status: malformed.status, error: malformed.body.error }).toEqual({
      path,
      status: 400,
      error: 'invalid_chat',
    });
    // Under Discord the same value must be a Snowflake.
    expect((await get(`${path}?chat=0&host=discord`)).body.error).toBe('invalid_chat');
    expect((await get(`${path}?chat=${TEST_DISCORD_CHANNEL_ID}&host=discord`)).status).toBe(200);
  }
  expect((await get('/group-memories?chat=abc')).body.message).toBe('chat must be an integer');
});

test('the group-memory switch of a Telegram chat keeps its error, and a Snowflake keeps its own', async () => {
  const { put } = await panel();

  const telegram = await put('/chats/abc/group-memory', { enabled: true });
  expect(telegram.status).toBe(400);
  expect(telegram.body).toMatchObject({ error: 'invalid_chat_id', message: 'Chat ID must be a nonzero safe integer' });

  const discord = await put('/chats/-100100/group-memory?host=discord', { enabled: true });
  expect(discord.status).toBe(400);
  expect(discord.body).toMatchObject({ error: 'invalid_chat_id', message: 'chat_id must be a Discord ID' });
});

test('the dictionary reads a Telegram chat as it always did and refuses a host that names no chat', async () => {
  const { get, put } = await panel();

  // Group scope: the chat is required and must be a Telegram id; the words did not change.
  const missing = await get('/dictionary?scope=group');
  expect(missing).toMatchObject({
    status: 400,
    body: { error: 'invalid_chat', message: 'chat is required for the group scope' },
  });
  const long = await get('/dictionary?scope=group&chat=1122334455667788990');
  expect(long).toMatchObject({
    status: 400,
    body: { error: 'invalid_chat', message: 'chat is required for the group scope' },
  });
  expect((await get('/dictionary?scope=group&chat=123456789')).status).toBe(200);
  expect((await get(`/dictionary?scope=group&host=discord&chat=${TEST_DISCORD_CHANNEL_ID}`)).status).toBe(200);
  expect((await get('/dictionary?scope=group&host=discord&chat=123456789')).body.error).toBe('invalid_chat');
  // The global scope names neither.
  expect((await get('/dictionary?scope=global&host=discord')).body.error).toBe('invalid_chat');

  // Settings: a malformed Telegram chat keeps its message; a Discord channel reads as a Snowflake.
  expect(await get('/dictionary/settings?chat=abc')).toMatchObject({
    status: 400,
    body: { error: 'invalid_chat', message: 'chat must be a Telegram chat ID' },
  });
  expect((await get(`/dictionary/settings?chat=${TEST_DISCORD_CHANNEL_ID}&host=discord`)).status).toBe(200);
  // A Telegram id is not a Discord channel, even though the same endpoint answered it a moment ago.
  expect((await get('/dictionary/settings?chat=123456789&host=discord')).body.error).toBe('invalid_chat');

  // A host without a chat would silently write the global setting: refuse it, for the read and the write alike.
  const noChat = await get('/dictionary/settings?host=discord');
  expect(noChat).toMatchObject({ status: 400, body: { error: 'invalid_chat' } });
  const emptyChat = await put('/dictionary/settings?host=discord&chat=', { injection_mode: 'off' });
  expect(emptyChat).toMatchObject({ status: 400, body: { error: 'invalid_chat' } });
  const globalWrite = await put('/dictionary/settings', { injection_mode: 'off' });
  expect(globalWrite.status).toBe(200);
  const channelWrite = await put(`/dictionary/settings?host=discord&chat=${TEST_DISCORD_CHANNEL_ID}`, {
    injection_mode: 'on_demand',
  });
  expect(channelWrite.status, JSON.stringify(channelWrite.body)).toBe(200);
});

test('a memo is filed under a Telegram chat as before, and the long ids only a Snowflake can be are refused without a host', async () => {
  const { f } = await panel();
  const create = async (body: unknown) => {
    const response = await f.call('/memories', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const bad = await create({ chat_id: TEST_DISCORD_CHANNEL_ID, summary: 's', detail: 'd' });
  expect(bad.status).toBe(400);
  expect(bad.body).toMatchObject({ error: 'invalid_body' });
  expect(bad.body.message).toMatch(/^chat_id, summary \(1-\d+\), and detail \(1-\d+\) are required$/);
  const discord = await create({ host_kind: 'discord', chat_id: '123456789', summary: 's', detail: 'd' });
  expect(discord.body.error).toBe('invalid_chat_id');
});
