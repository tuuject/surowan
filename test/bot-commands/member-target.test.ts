/**
 * Whom `/ignorethem` and `/unignorethem` name on Telegram: a numeric id, an
 * `@username`, a mention of a member without one, or the message replied to.
 */
import type { Message } from 'grammy/types';
import { describe, expect, test } from 'vitest';
import { parseBotCommand } from '../../src/ingress/telegram-ingestion/commands.ts';
import { BOT_USERNAME, commandUpdate, message } from './fixtures.ts';

const BOT_ID = 999n;
const BOB = { id: 99, is_bot: false, first_name: 'Bob', last_name: 'B\nuilder' };

type Reply = NonNullable<Message['reply_to_message']>;

/** The message `/name …` is replying to, sent by Bob unless told otherwise. */
function reply(overrides: Partial<Reply> = {}): Reply {
  return {
    message_id: 5,
    date: 1_700_000_000,
    chat: { id: -100, type: 'supergroup', title: 'Group' },
    from: BOB,
    text: 'hi',
    ...overrides,
  } as Reply;
}

function target(text: string, overrides: Partial<Message> = {}) {
  const command = { ...message(commandUpdate(1, 1, text).message), ...overrides } as unknown as Message;
  return parseBotCommand(command, BOT_USERNAME, BOT_ID)?.target;
}

describe('the argument', () => {
  test('a numeric id and an @username are read as written, for both commands', () => {
    expect(target('/ignorethem 99')).toEqual({ kind: 'user', id: 99n, label: null });
    expect(target(`/unignorethem@${BOT_USERNAME}  99 `)).toEqual({ kind: 'user', id: 99n, label: null });
    expect(target('/ignorethem @Bob_99')).toEqual({ kind: 'username', username: 'Bob_99' });
  });

  test('a mention of a member without a username carries the account itself', () => {
    const text = '/ignorethem Bob the 🏗 Builder';
    const entities: Message['entities'] = [
      { type: 'bot_command', offset: 0, length: 11 },
      { type: 'text_mention', offset: 12, length: text.length - 12, user: BOB },
    ];
    expect(target(text, { entities })).toEqual({ kind: 'user', id: 99n, label: 'Bob B uilder' });
    // More than the mention itself is not a member.
    expect(target(`${text} please`, { entities })).toBeUndefined();
  });

  test('anything else names nobody, even in a reply', () => {
    for (const argument of ['bob', '@bob @carol', '99 98', '-100123', '0', '9007199254740992', '1.5', '@']) {
      expect(target(`/ignorethem ${argument}`, { reply_to_message: reply() }), argument).toBeUndefined();
    }
  });

  test('an argument wins over the message replied to', () => {
    expect(target('/ignorethem 7', { reply_to_message: reply() })).toMatchObject({ id: 7n });
  });
});

describe('the message replied to', () => {
  test('names its author when nothing follows the command', () => {
    expect(target('/ignorethem', { reply_to_message: reply() })).toEqual({
      kind: 'user',
      id: 99n,
      label: 'Bob B uilder',
    });
    expect(target('/ignorethem')).toBeUndefined();
  });

  test('an anonymous administrator or a channel has no account to ignore', () => {
    const chat = { id: -100, type: 'supergroup', title: 'Group' } as const;
    expect(target('/ignorethem', { reply_to_message: reply({ sender_chat: chat }) })).toBeUndefined();
  });

  test('the creation notice every plain topic message points at is not a reply', () => {
    const root = reply({ forum_topic_created: { name: 'Topic', icon_color: 7322096 } });
    expect(target('/ignorethem', { is_topic_message: true, reply_to_message: root })).toBeUndefined();
  });
});

test('the bot itself is recognised however it is named', () => {
  const bot = { id: 999, is_bot: true, first_name: 'Surowan', username: BOT_USERNAME };
  expect(target('/ignorethem 999')).toEqual({ kind: 'self' });
  expect(target(`/ignorethem @${BOT_USERNAME.toUpperCase()}`)).toEqual({ kind: 'self' });
  expect(target('/ignorethem', { reply_to_message: reply({ from: bot }) })).toEqual({ kind: 'self' });
});

test('other commands never carry a target', () => {
  const command = {
    ...message(commandUpdate(1, 1, '/ignoreme 99').message),
    reply_to_message: reply(),
  } as unknown as Message;
  expect(parseBotCommand(command, BOT_USERNAME, BOT_ID)).toEqual({ name: 'ignoreme', messageId: 1n });
});
