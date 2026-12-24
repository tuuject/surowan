/** `/ignorethem` and `/unignorethem` on Discord: the member option, the public answer and the refusals. */
import { afterEach, expect, test, vi } from 'vitest';
import { ALICE_ID, BOT_ID, closeConnectionFixtures, openChain } from './chain-fixtures.ts';
import type { Chain } from './chain-types.ts';
import { ADMIN, BOB, callbacks, DENIED, edits, lastEdit, slashCommand } from './command-fixtures.ts';
import { EPHEMERAL } from './interaction-fakes.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await closeConnectionFixtures();
});

/** The option as Discord sends a picked member: type 6, the user id as its value. */
const member = (value: unknown, name = 'member') => [{ name, type: 6, value }];
const ignored = (chain: Chain) => chain.configStore.current().config.discord.chats[0]?.ignored_user_ids ?? [];

test('an administrator ignores a member and takes them back, in public and without pinging them', async () => {
  const chain = await openChain();
  await chain.interact(slashCommand({ name: 'ignorethem', user: ADMIN, rawOptions: member(ALICE_ID) }));
  // Deferred without the ephemeral flag: the reminder is for the whole channel.
  expect(callbacks(chain)[0]?.callback).toEqual({ type: 5 });
  expect(lastEdit(chain)).toBe(
    [
      `已忽略 <@${ALICE_ID}> (${ALICE_ID}) 在本 Chat 的消息，配置已立即生效。`,
      '成员也可以自己发送 /ignoreme 或 /unignoreme，管理自己的忽略状态。',
    ].join('\n'),
  );
  expect(edits(chain).at(-1)?.edit.allowed_mentions).toEqual({ parse: [] });
  expect(ignored(chain)).toEqual([ALICE_ID]);

  await chain.interact(slashCommand({ name: 'unignorethem', user: ADMIN, rawOptions: member(ALICE_ID) }));
  expect(lastEdit(chain)).toContain(`已恢复接收 <@${ALICE_ID}>`);
  expect(ignored(chain)).toEqual([]);
});

test('a member who is not an administrator is refused privately', async () => {
  const chain = await openChain();
  await chain.interact(slashCommand({ name: 'ignorethem', user: BOB, rawOptions: member(ALICE_ID) }));
  expect(callbacks(chain)[0]?.callback).toMatchObject({ type: 4, data: { content: DENIED, flags: EPHEMERAL } });
  expect(ignored(chain)).toEqual([]);
});

test('the bot itself and an option that is not a member change nothing', async () => {
  const chain = await openChain();
  await chain.interact(slashCommand({ name: 'ignorethem', user: ADMIN, rawOptions: member(BOT_ID) }));
  expect(lastEdit(chain)).toBe('这是 Bot 自己，不能加入或移出忽略名单。');
  for (const rawOptions of [
    [],
    member('not-an-id'),
    member(ALICE_ID, 'value'),
    [{ name: 'member', type: 3, value: ALICE_ID }],
  ]) {
    await chain.interact(slashCommand({ name: 'ignorethem', user: ADMIN, rawOptions }));
    expect(lastEdit(chain)).toContain('请指明要操作的成员');
  }
  expect(ignored(chain)).toEqual([]);
});
