/**
 * Admin Playground API: the read links the run inspector depends on.
 *
 * A room message says which Release admitted it and which run published it, a
 * participant says whether it is the room's own bot, and a send names the room
 * sequence of the message it published. Bot output here is written by the real
 * Playground delivery host, so these tests read the same rows a real run does.
 */

import { eq } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { buckets, conversations, invocations } from '../../src/store/schema/index.ts';
import {
  createRoom,
  fixture,
  get,
  latestSeq,
  publishBotReply,
  readJson,
  release,
  roomState,
  sendMessage,
} from './playground-fixtures.ts';

interface TimelineItem {
  readonly message_id: string;
  readonly seq: string;
  readonly sent_by_bot: boolean;
  readonly input_state: string | null;
  readonly send_state: string | null;
  readonly invocation_id: string | null;
  readonly release_id: string | null;
  readonly sender: { readonly id: string; readonly name: string | null; readonly is_bot: boolean } | null;
}

interface SendPayload {
  readonly id: string;
  readonly invocation_id: string;
  readonly kind: string;
  readonly state: string;
  readonly message_id: string | null;
  readonly message_seq: string | null;
}

async function timeline(f: Awaited<ReturnType<typeof fixture>>, roomId: string) {
  const response = await f.server.handle(get(`/api/playground/rooms/${roomId}/messages`, f.cookie));
  expect(response.status).toBe(200);
  const page = await readJson<{ items: TimelineItem[] }>(response);
  return new Map(page.items.map((item) => [item.seq, item]));
}

async function releaseInputCount(
  f: Awaited<ReturnType<typeof fixture>>,
  roomId: string,
  releaseId: string,
): Promise<number> {
  const response = await f.server.handle(get(`/api/playground/rooms/${roomId}/releases/${releaseId}`, f.cookie));
  expect(response.status).toBe(200);
  return (await readJson<{ release: { input_count: number } }>(response)).release.input_count;
}

test('the timeline links inputs to their Release and bot output to its run', async () => {
  const f = await fixture();
  try {
    const room = await createRoom(f, 'Inspector Room', 'room-inspector', [{ name: 'Ada' }]);
    const ada = (await roomState(f, room.id)).participants[0]!.id;
    const sealedSeq = (
      await readJson<{ seq: string }>(
        await sendMessage(f, room.id, { request_key: 'msg-1', sender_id: ada, text: 'one' }),
      )
    ).seq;
    const prepared = await roomState(f, room.id);
    const released = await readJson<{ release_id: string; invocation_id: string }>(
      await release(f, room.id, {
        request_key: 'rel-1',
        revision: prepared.room.revision,
        through_seq: latestSeq(prepared),
      }),
    );
    const reply = await publishBotReply(f, room.id, released.invocation_id, 'hi from the room');
    const heldSeq = (
      await readJson<{ seq: string }>(
        await sendMessage(f, room.id, { request_key: 'msg-2', sender_id: ada, text: 'still held' }),
      )
    ).seq;

    // The bot's own room identity is a participant, and says what it is.
    const detail = await roomState(f, room.id);
    expect(detail.participants.map((member) => [member.name, member.is_bot])).toEqual([
      ['Ada', false],
      ['Surowan', true],
    ]);

    const bySeq = await timeline(f, room.id);
    expect(bySeq.get(sealedSeq)).toMatchObject({
      sent_by_bot: false,
      input_state: 'released',
      invocation_id: null,
      release_id: released.release_id,
    });
    expect(bySeq.get(heldSeq)).toMatchObject({
      input_state: 'held',
      invocation_id: null,
      release_id: null,
    });
    expect(bySeq.get(reply.seq)).toMatchObject({
      sent_by_bot: true,
      send_state: 'success',
      invocation_id: released.invocation_id,
      release_id: null,
      sender: { is_bot: true },
    });

    // A Release detail's sends carry the same link: row id, and room sequence.
    const releaseBody = await readJson<{ sends: SendPayload[] }>(
      await f.server.handle(get(`/api/playground/rooms/${room.id}/releases/${released.release_id}`, f.cookie)),
    );
    expect(releaseBody.sends.map((send) => [send.invocation_id, send.message_id, send.message_seq])).toEqual([
      [released.invocation_id, reply.messageId, reply.seq],
    ]);
  } finally {
    f.store.close();
  }
});

test('an invocation read lists that run only, for a Release run and a receipt run alike', async () => {
  const f = await fixture();
  try {
    const room = await createRoom(f, 'Inspector Room', 'room-a', [{ name: 'Ada' }]);
    const ada = (await roomState(f, room.id)).participants[0]!.id;
    await sendMessage(f, room.id, { request_key: 'msg-1', sender_id: ada, text: 'one' });
    const prepared = await roomState(f, room.id);
    const released = await readJson<{ release_id: string; invocation_id: string }>(
      await release(f, room.id, {
        request_key: 'rel-1',
        revision: prepared.room.revision,
        through_seq: latestSeq(prepared),
      }),
    );
    const first = await publishBotReply(f, room.id, released.invocation_id, 'first reply');
    const second = await publishBotReply(f, room.id, released.invocation_id, 'second reply');

    // A run no Release opened - an alarm or a task receipt - is reachable too.
    const conversation = f.store.orm
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.chatId, BigInt(room.id)))
      .get();
    if (conversation === undefined) {
      throw new Error('room has no conversation');
    }
    const stamp = new Date().toISOString();
    const receiptBucket = f.store.orm
      .insert(buckets)
      .values({
        conversationId: conversation.id,
        state: 'queued',
        firstReceivedAt: stamp,
        deadlineAt: stamp,
        createdAt: stamp,
        updatedAt: stamp,
      })
      .returning({ id: buckets.id })
      .get();
    if (receiptBucket === undefined) {
      throw new Error('buckets insert returned no row');
    }
    const receiptRun = f.store.orm
      .insert(invocations)
      .values({
        bucketId: receiptBucket.id,
        conversationId: conversation.id,
        state: 'running',
        configHash: 'receipt-config',
        promptVersion: 1n,
        createdAt: stamp,
      })
      .returning({ id: invocations.id })
      .get();
    if (receiptRun === undefined) {
      throw new Error('invocations insert returned no row');
    }
    const receiptReply = await publishBotReply(f, room.id, receiptRun.id.toString(), 'receipt reply');

    const bySeq = await timeline(f, room.id);
    const detail = await readJson<{ invocation: { id: string; release_id: string | null }; sends: SendPayload[] }>(
      await f.server.handle(get(`/api/playground/rooms/${room.id}/invocations/${released.invocation_id}`, f.cookie)),
    );
    expect(detail.invocation).toMatchObject({ id: released.invocation_id, release_id: released.release_id });
    // Only this run's sends, oldest first, each naming the message it published
    // by row id and by the room sequence the timeline shows.
    expect(detail.sends.map((send) => [send.invocation_id, send.message_id, send.message_seq])).toEqual([
      [released.invocation_id, first.messageId, first.seq],
      [released.invocation_id, second.messageId, second.seq],
    ]);
    // Each `message_seq` is the room sequence of the message the timeline shows.
    for (const reply of [first, second]) {
      expect(bySeq.get(reply.seq)).toMatchObject({ seq: reply.seq, invocation_id: released.invocation_id });
    }

    const receipt = await readJson<{ invocation: { release_id: string | null }; sends: SendPayload[] }>(
      await f.server.handle(get(`/api/playground/rooms/${room.id}/invocations/${receiptRun.id}`, f.cookie)),
    );
    expect(receipt.invocation.release_id).toBeNull();
    expect(receipt.sends.map((send) => [send.invocation_id, send.message_seq])).toEqual([
      [receiptRun.id.toString(), receiptReply.seq],
    ]);

    // The collection endpoint stays a summary list: sends live in the detail.
    const listed = await readJson<{ items: Record<string, unknown>[] }>(
      await f.server.handle(get(`/api/playground/rooms/${room.id}/invocations`, f.cookie)),
    );
    expect(listed.items.length).toBeGreaterThan(0);
    expect(listed.items.some((item) => 'sends' in item)).toBe(false);

    // Another room's run is still not found through this room.
    const other = await createRoom(f, 'Other Room', 'room-b', [{ name: 'Eve' }]);
    const eve = (await roomState(f, other.id)).participants[0]!.id;
    await sendMessage(f, other.id, { request_key: 'other-msg', sender_id: eve, text: 'other' });
    const otherState = await roomState(f, other.id);
    const otherRelease = await readJson<{ invocation_id: string }>(
      await release(f, other.id, {
        request_key: 'rel-other',
        revision: otherState.room.revision,
        through_seq: latestSeq(otherState),
      }),
    );
    const foreign = await f.server.handle(
      get(`/api/playground/rooms/${room.id}/invocations/${otherRelease.invocation_id}`, f.cookie),
    );
    expect(foreign.status).toBe(404);
  } finally {
    f.store.close();
  }
});

test('a release detail counts every input it sealed, not just the loaded page', async () => {
  const f = await fixture();
  try {
    const room = await createRoom(f, 'Inspector Room', 'room-count', [{ name: 'Ada' }]);
    const ada = (await roomState(f, room.id)).participants[0]!.id;

    // An empty Release seals nothing and answers 0 rather than null.
    const opened = await roomState(f, room.id);
    const empty = await readJson<{ release_id: string }>(
      await release(f, room.id, {
        request_key: 'rel-empty',
        revision: opened.room.revision,
        through_seq: latestSeq(opened),
      }),
    );
    expect(await releaseInputCount(f, room.id, empty.release_id)).toBe(0);

    // One Release over two held inputs.
    await sendMessage(f, room.id, { request_key: 'msg-1', sender_id: ada, text: 'one' });
    await sendMessage(f, room.id, { request_key: 'msg-2', sender_id: ada, text: 'two' });
    const prepared = await roomState(f, room.id);
    const sealed = await readJson<{ release_id: string; invocation_id: string }>(
      await release(f, room.id, {
        request_key: 'rel-1',
        revision: prepared.room.revision,
        through_seq: latestSeq(prepared),
      }),
    );
    expect(await releaseInputCount(f, room.id, sealed.release_id)).toBe(2);

    // The count comes from the input rows, not the loaded timeline: a page of
    // one message still reports two, so an old Release pages the same way.
    const page = await readJson<{ items: unknown[] }>(
      await f.server.handle(get(`/api/playground/rooms/${room.id}/messages?limit=1`, f.cookie)),
    );
    expect(page.items).toHaveLength(1);
    expect(await releaseInputCount(f, room.id, sealed.release_id)).toBe(2);
  } finally {
    f.store.close();
  }
});
