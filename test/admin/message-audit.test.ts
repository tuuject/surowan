/**
 * Admin message audit: Telegram sender identity is preserved per revision.
 */
import { expect, test } from 'vitest';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import { fixture, PASSWORD, post, readJson, request, sessionCookie, textUpdate } from './fixtures.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';

test('message audit preserves Telegram sender IDs as strings and distinguishes user, channel and missing identity', async () => {
  const { store, server, configStore } = await fixture();
  try {
    const ingestion = new TelegramIngestion(store, configStore, { id: 999 });
    const userId = Number.MAX_SAFE_INTEGER;
    const user = textUpdate(1, 10, 'large sender ID');
    user.message!.from!.id = userId;
    const storedUser = ingestion.ingest(user);
    ingestion.ingest({
      update_id: 2,
      edited_message: { ...user.message!, text: 'edited large sender ID', edit_date: 1_700_000_100 },
    });
    const channel = textUpdate(3, 11, 'anonymous channel message');
    channel.message!.sender_chat = { id: -1009876543210, type: 'channel', title: 'Channel' };
    const storedChannel = ingestion.ingest(channel);
    const unknown = textUpdate(4, 12, 'no sender');
    const storedUnknown = ingestion.ingest(unknown);
    store.db
      .prepare('UPDATE message_revisions SET sender_id = NULL WHERE message_id = ?')
      .run(storedUnknown.messageId!);
    await createAdminAccount(store.orm, { username: 'owner', password: PASSWORD });
    const cookie = sessionCookie(
      await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD })),
    );
    const headers = { cookie };
    const listing = await readJson(await server.handle(request('/api/messages', { headers })));
    expect(
      listing.items.find((item: { id: string }) => item.id === storedUser.messageId?.toString())?.sender,
    ).toMatchObject({ telegram_id: userId.toString(), telegram_type: 'user', username: null });
    expect(
      listing.items.find((item: { id: string }) => item.id === storedChannel.messageId?.toString())?.sender,
    ).toMatchObject({ telegram_id: '-1009876543210', telegram_type: 'sender_chat', display_name: 'Channel' });
    expect(
      listing.items.find((item: { id: string }) => item.id === storedUnknown.messageId?.toString())?.sender,
    ).toBeNull();
    const detail = await readJson(await server.handle(request(`/api/messages/${storedUser.messageId}`, { headers })));
    expect(detail.revisions).toHaveLength(2);
    for (const revision of detail.revisions) {
      expect(revision.sender).toMatchObject({ telegram_id: '9007199254740991', telegram_type: 'user' });
    }
    const anonymous = await readJson(
      await server.handle(request(`/api/messages/${storedChannel.messageId}`, { headers })),
    );
    expect(anonymous.revisions[0].sender).toMatchObject({
      telegram_id: '-1009876543210',
      telegram_type: 'sender_chat',
    });
    const missing = await readJson(
      await server.handle(request(`/api/messages/${storedUnknown.messageId}`, { headers })),
    );
    expect(missing.revisions[0].sender).toBeNull();
  } finally {
    store.close();
  }
});

test('message listing pages newest-first, counts an edited message once and holds its snapshot', async () => {
  const { store, server, configStore } = await fixture();
  try {
    const ingestion = new TelegramIngestion(store, configStore, { id: 999 });
    const ids = [10, 11, 12, 13, 14].map(
      (messageId, index) =>
        ingestion.ingest(textUpdate(index + 1, messageId, messageId === 13 ? 'needle' : `plain ${messageId}`))
          .messageId!,
    );
    const edited = textUpdate(6, 11, 'edited needle');
    ingestion.ingest({ update_id: 6, edited_message: { ...edited.message!, edit_date: 1_700_000_100 } });
    await createAdminAccount(store.orm, { username: 'owner', password: PASSWORD });
    const cookie = sessionCookie(
      await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD })),
    );
    const list = async (query: string) =>
      await readJson(await server.handle(request(`/api/messages?${query}`, { headers: { cookie } })));
    const page = (listing: { items: { id: string }[] }) => listing.items.map((item) => item.id);
    const id = (index: number) => ids[index]!.toString();

    const first = await list('limit=2');
    expect(first).toMatchObject({ total: 5, new_count: 0, limit: 2, offset: 0 });
    expect(page(first)).toEqual([id(4), id(3)]);
    const second = await list('limit=2&offset=2');
    expect(page(second)).toEqual([id(2), id(1)]);
    expect(second.items[1]).toMatchObject({ text: 'edited needle', revision_count: 2 });

    // The search reads the current revision only: the edit's old text no longer matches.
    const found = await list('search=needle');
    expect(found.total).toBe(2);
    expect(page(found)).toEqual([id(3), id(1)]);
    expect((await list('search=plain%2011')).total).toBe(0);

    ingestion.ingest(textUpdate(7, 15, 'after the snapshot'));
    const held = await list(`limit=2&as_of=${first.as_of}`);
    expect(held).toMatchObject({ total: 5, new_count: 1, as_of: first.as_of });
    expect(page(held)).toEqual([id(4), id(3)]);
  } finally {
    store.close();
  }
});
