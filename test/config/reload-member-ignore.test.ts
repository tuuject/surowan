/** `/ignorethem` and `/unignorethem` end to end on Telegram: who may run them, whom they find, and what they write. */
import type { Update } from 'grammy/types';
import { expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import type { CommandSender } from '../../src/orchestration/bot-commands/index.ts';
import { ADMIN, CHAT_ID, type Fixture, groupUpdate, setup, textUpdate } from './reload-fixtures.ts';

const CHAT = { hostKind: 'telegram', hostChatId: BigInt(CHAT_ID) } as const;
const BOB: CommandSender = { id: 99n, name: 'Bob', username: 'bob' };
const HINT = '成员也可以自己发送 /ignoreme 或 /unignoreme，管理自己的忽略状态。';

/** A message of a member in the configured chat. */
function from(updateId: number, sender: { id: number; name: string; username?: string }, text = 'hello'): Update {
  const update = groupUpdate(updateId, updateId + 10, CHAT_ID, sender.id);
  update.message = {
    ...update.message!,
    text,
    from: {
      id: sender.id,
      is_bot: false,
      first_name: sender.name,
      ...(sender.username === undefined ? {} : { username: sender.username }),
    },
  } as unknown as NonNullable<Update['message']>;
  return update;
}

/** Sends `text` as Alice (the administrator) and runs the command it is. */
async function send(fixture: Fixture, updateId: number, text: string, reply?: Update): Promise<string> {
  const update = textUpdate(updateId, updateId + 10, text);
  update.message!.entities = [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }];
  if (reply !== undefined) {
    update.message = { ...update.message!, reply_to_message: reply.message } as unknown as NonNullable<
      Update['message']
    >;
  }
  const { command } = fixture.ingestion.ingest(update);
  if (command === undefined) {
    throw new Error(`not a command: ${text}`);
  }
  return await fixture.commands.run(command, CHAT, ADMIN);
}

const ignored = (fixture: Fixture) => fixture.configStore.current().config.telegram.chats[0]?.ignored_user_ids;

test('an administrator ignores a member by reply and takes them back by id, and members learn of their own commands', async () => {
  const fixture = await setup();
  try {
    const bob = { id: 99, name: 'Bob' };
    expect(await send(fixture, 1, '/ignorethem', from(100, bob))).toBe(
      ['已忽略 Bob (99) 在本 Chat 的消息，配置已立即生效。', HINT].join('\n'),
    );
    expect(ignored(fixture)).toEqual([99]);
    expect((await loadConfig(fixture.configPath)).config.telegram.chats[0]?.ignored_user_ids).toEqual([99]);
    expect(fixture.ingestion.ingest(from(2, bob))).toEqual({});

    const written = await fixture.readText();
    await send(fixture, 3, '/ignorethem 99');
    expect(await fixture.readText()).toBe(written);

    expect(await send(fixture, 4, '/unignorethem 99')).toBe(
      ['已恢复接收 99 在本 Chat 的消息，配置已立即生效。', HINT].join('\n'),
    );
    expect(ignored(fixture)).toEqual([]);
    expect(fixture.ingestion.ingest(from(5, bob)).messageId).toBeDefined();
  } finally {
    fixture.store.close();
  }
});

test('a member an administrator ignored can still undo it alone, and is told how', async () => {
  const fixture = await setup();
  try {
    await send(fixture, 1, '/ignorethem 99');
    expect(await fixture.commands.run({ name: 'help' }, CHAT, BOB)).toContain(
      'Bot 正在忽略你在本 Chat 的消息，发送 /unignoreme 可恢复。',
    );
    await fixture.commands.run({ name: 'unignoreme' }, CHAT, BOB);
    expect(ignored(fixture)).toEqual([]);
  } finally {
    fixture.store.close();
  }
});

test('an @username finds the account that used it last, whatever its case', async () => {
  const fixture = await setup();
  try {
    fixture.ingestion.ingest(from(1, { id: 98, name: 'Old Bob', username: 'bob' }), new Date('2026-08-15T12:00:00Z'));
    fixture.ingestion.ingest(from(2, { id: 99, name: 'Bob', username: 'Bob' }), new Date('2026-08-15T12:01:00Z'));
    expect(await send(fixture, 3, '/ignorethem @BOB')).toContain('已忽略 Bob (99) 在本 Chat 的消息');
    expect(ignored(fixture)).toEqual([99]);
    // The stored messages keep the name after the member is ignored.
    expect(await send(fixture, 4, '/unignorethem @bob')).toContain('已恢复接收 Bob (99) 在本 Chat 的消息');
  } finally {
    fixture.store.close();
  }
});

test('a command that names nobody it can act on explains itself and writes nothing', async () => {
  const fixture = await setup();
  try {
    const before = await fixture.readText();
    expect(await send(fixture, 1, '/ignorethem')).toContain('请指明要操作的成员：在 /ignorethem 后面');
    expect(await send(fixture, 2, '/unignorethem bob')).toContain('请指明要操作的成员：在 /unignorethem 后面');
    expect(await send(fixture, 3, '/ignorethem @stranger')).toContain('找不到 @stranger');
    expect(await fixture.commands.run({ name: 'ignorethem', target: { kind: 'self' } }, CHAT, ADMIN)).toBe(
      '这是 Bot 自己，不能加入或移出忽略名单。',
    );
    expect(await fixture.readText()).toBe(before);
  } finally {
    fixture.store.close();
  }
});

test('a member who is not an administrator is refused', async () => {
  const fixture = await setup();
  try {
    const before = await fixture.readText();
    for (const name of ['ignorethem', 'unignorethem'] as const) {
      expect(
        await fixture.commands.runOutcome({ name, target: { kind: 'user', id: 42n, label: null } }, CHAT, BOB),
      ).toEqual({ kind: 'refused', text: '该命令仅对本 Bot 的管理员可用。' });
    }
    expect(await fixture.readText()).toBe(before);
  } finally {
    fixture.store.close();
  }
});
