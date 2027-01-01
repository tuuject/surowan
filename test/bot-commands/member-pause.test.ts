/**
 * `pause_by_members`: a Chat opens `/pause` to its members, and nothing else.
 * `/resume` stays with the administrators, and an identity nobody can name
 * never counts as a member.
 */
import type { Update } from 'grammy/types';
import { afterAll, describe, expect, test } from 'vitest';
import {
  BOT_COMMAND_CATALOG,
  botCommandEntry,
  type ControlCommandName,
  commandListing,
  commandsFor,
} from '../../src/orchestration/bot-commands/catalog.ts';
import type { CommandSender } from '../../src/orchestration/bot-commands/index.ts';
import { commandMessages } from '../../src/orchestration/bot-commands/messages/index.ts';
import { CHAT_LANGUAGES } from '../../src/platform/chat-language.ts';
import type { ChatConfigRef } from '../../src/platform/config/index.ts';
import { chatPause } from '../../src/store/schema/index.ts';
import type { FixtureConfig } from '../helpers.ts';
import { ALICE, cleanupDirectories, FIXED_NOW, setup } from './fixtures.ts';

afterAll(cleanupDirectories);

const OPEN_ID = -1001234567890;
const CLOSED_ID = -1009876543210;
const OPEN: ChatConfigRef = { hostKind: 'telegram', hostChatId: BigInt(OPEN_ID) };
const CLOSED: ChatConfigRef = { hostKind: 'telegram', hostChatId: BigInt(CLOSED_ID) };
const BOB: CommandSender = { id: 99n, name: 'Bob', username: 'bob' };
const DENIED = '该命令仅对本 Bot 的管理员可用。';

function groups(edit: (chats: FixtureConfig['telegram']['chats']) => void = () => undefined) {
  return (config: FixtureConfig): void => {
    config.telegram.admins = [42];
    config.telegram.chats = [{ id: OPEN_ID, pause_by_members: true }, { id: CLOSED_ID }];
    edit(config.telegram.chats);
  };
}

/** A group message, so the Chat has the stored row `/pause` writes against. */
function groupMessage(updateId: number, chatId: number): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000 + updateId,
      chat: { id: chatId, type: 'supergroup', title: 'Group' },
      from: { id: 99, is_bot: false, first_name: 'Bob' },
      text: 'hello',
    },
  };
}

async function openFixture(edit?: Parameters<typeof groups>[0]) {
  const fixture = await setup(groups(edit));
  fixture.ingestion.ingest(groupMessage(1, OPEN_ID), FIXED_NOW);
  fixture.ingestion.ingest(groupMessage(2, CLOSED_ID), FIXED_NOW);
  const paused = () => fixture.store.orm.select().from(chatPause).all().length;
  const run = (name: ControlCommandName, sender: CommandSender | null, chat = OPEN) =>
    fixture.commands.runOutcome({ name, messageId: 1n }, chat, sender, FIXED_NOW);
  return { ...fixture, paused, run };
}

const listed = (reply: string): string[] => [...reply.matchAll(/^\/([a-z_]+) — /gm)].map((match) => match[1] ?? '');

describe('running /pause', () => {
  test('a member pauses the Chat that opened it, and only an administrator resumes it', async () => {
    const { store, paused, run } = await openFixture();
    try {
      // The reply does not send them to a `/resume` they cannot run.
      expect(await run('pause', BOB)).toEqual({
        kind: 'done',
        text: '已暂停本群互动，本 Bot 的管理员发送 /resume 可恢复。',
      });
      expect(paused()).toBe(1);
      expect(await run('resume', BOB)).toEqual({ kind: 'refused', text: DENIED });
      expect(paused()).toBe(1);
      expect(await run('resume', ALICE)).toEqual({ kind: 'done', text: '已恢复本群互动。' });
      expect(paused()).toBe(0);
      expect(await run('pause', ALICE)).toEqual({ kind: 'done', text: '已暂停本群互动，发送 /resume 可恢复。' });
    } finally {
      store.close();
    }
  });

  test('the setting reaches neither another Chat nor another command', async () => {
    const { store, paused, run } = await openFixture();
    try {
      expect(await run('pause', BOB, CLOSED)).toEqual({ kind: 'refused', text: DENIED });
      for (const entry of BOT_COMMAND_CATALOG.filter((item) => item.tier === 'admin' && item.name !== 'pause')) {
        expect(await run(entry.name as ControlCommandName, BOB), entry.name).toEqual({ kind: 'refused', text: DENIED });
      }
      expect(paused()).toBe(0);
    } finally {
      store.close();
    }
  });

  test('an anonymous identity is refused and told to use a personal account', async () => {
    const { store, paused, run } = await openFixture();
    try {
      expect(await run('pause', null)).toEqual({
        kind: 'refused',
        text: '无法识别发送者，请使用个人账号发送命令。',
      });
      expect(await run('pause', null, CLOSED)).toEqual({ kind: 'refused', text: DENIED });
      expect(paused()).toBe(0);
    } finally {
      store.close();
    }
  });

  test('a published change applies to the next command, and false is the default spelled out', async () => {
    const { store, configStore, run } = await openFixture();
    try {
      const current = configStore.current();
      const next = structuredClone(current.config);
      next.telegram.chats[0]!.pause_by_members = false;
      next.telegram.chats[1]!.pause_by_members = true;
      configStore.publish({ ...current, config: next });
      expect(await run('pause', BOB)).toEqual({ kind: 'refused', text: DENIED });
      expect((await run('pause', BOB, CLOSED)).kind).toBe('done');
    } finally {
      store.close();
    }
  });
});

describe('listing /pause', () => {
  test('/help shows it among the member commands exactly where it is open', async () => {
    const { store, commands } = await openFixture();
    try {
      const help = (chat: ChatConfigRef, sender: CommandSender | null) =>
        commands.run({ name: 'help' }, chat, sender, FIXED_NOW);
      const member = await help(OPEN, BOB);
      expect(listed(member)).toEqual(['ask', 'help', 'pause', 'status', 'whoami', 'ignoreme', 'unignoreme']);
      expect(member).not.toContain('管理员命令：');
      expect(listed(await help(CLOSED, BOB))).not.toContain('pause');
      expect(listed(await help(OPEN, null))).not.toContain('pause');

      const [everyone = '', administrators = ''] = (await help(OPEN, ALICE)).split('管理员命令：');
      expect(listed(everyone)).toContain('pause');
      expect(listed(administrators)).not.toContain('pause');
      expect(listed(administrators)).toContain('resume');
    } finally {
      store.close();
    }
  });

  test('an ignored member is not offered it', async () => {
    const { store, commands } = await openFixture((chats) => {
      chats[0]!.ignored_user_ids = [99];
    });
    try {
      expect(listed(await commands.run({ name: 'help' }, OPEN, BOB, FIXED_NOW))).toEqual([
        'ask',
        'help',
        'ignoreme',
        'unignoreme',
      ]);
    } finally {
      store.close();
    }
  });

  test('a menu marks it by what is known about the Chat it is shown in', () => {
    const pause = botCommandEntry('pause');
    expect(commandListing(pause, 'telegram')).toBe('暂停本群互动（仅管理员）');
    expect(commandListing(pause, 'telegram', 'zh-CN', { pause_by_members: true })).toBe('暂停本群互动');
    expect(commandListing(pause, 'discord', 'zh-CN', 'every')).toBe('暂停本群互动（默认仅管理员）');
    // A command no Chat can open keeps the plain marker even in a shared list.
    expect(commandListing(botCommandEntry('resume'), 'discord', 'zh-CN', 'every')).toBe('恢复本群互动（仅管理员）');
    for (const language of CHAT_LANGUAGES) {
      expect(commandMessages(language).pausedByMember, language).toContain('/resume');
      for (const entry of commandsFor('discord')) {
        const listing = commandListing(entry, 'discord', language, 'every');
        expect(listing.length, `${language}/${entry.name}: ${listing}`).toBeLessThanOrEqual(100);
      }
    }
  });
});
