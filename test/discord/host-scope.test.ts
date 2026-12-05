/**
 * Looking up a Chat by its native id always names the host: the same number can
 * be a Telegram chat and a Discord channel, and only the host tells them apart.
 */
import { afterEach, expect, test } from 'vitest';
import { hostChatScope } from '../../src/store/host-scope.ts';
import { chats } from '../../src/store/schema/index.ts';
import { type DiscordStoreFixture, openDiscordStore } from './store-fixtures.ts';

const open: DiscordStoreFixture[] = [];
afterEach(async () => {
  for (const fixture of open.splice(0)) {
    await fixture.close();
  }
});

async function twoHostsSameId() {
  const f = await openDiscordStore();
  open.push(f);
  const value = 1122334455667788990n;
  const stamp = new Date().toISOString();
  f.store.orm
    .insert(chats)
    .values([
      { id: 1n, hostKind: 'discord', hostChatId: value, canonicalChatId: value, type: 'group', updatedAt: stamp },
      { id: 2n, hostKind: 'telegram', hostChatId: value, canonicalChatId: value, type: 'group', updatedAt: stamp },
      {
        id: 3n,
        hostKind: 'discord',
        hostChatId: value + 1n,
        canonicalChatId: value + 1n,
        type: 'group',
        updatedAt: stamp,
      },
    ])
    .run();
  return { f, value };
}

const idsOf = (f: DiscordStoreFixture, scope: ReturnType<typeof hostChatScope>) =>
  f.store.orm
    .select({ id: chats.id })
    .from(chats)
    .where(scope)
    .orderBy(chats.id)
    .all()
    .map((row) => row.id);

test('a native id resolves only inside its own host', async () => {
  const { f, value } = await twoHostsSameId();

  expect(idsOf(f, hostChatScope('discord', [value]))).toEqual([1n]);
  expect(idsOf(f, hostChatScope('telegram', [value]))).toEqual([2n]);
  expect(idsOf(f, hostChatScope('discord', [value, value + 1n]))).toEqual([1n, 3n]);
});

test('an empty list of ids matches nothing instead of the whole host', async () => {
  const { f } = await twoHostsSameId();

  expect(idsOf(f, hostChatScope('discord', []))).toEqual([]);
});
