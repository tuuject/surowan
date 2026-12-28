import { afterAll, expect, test } from 'vitest';
import { ContextRefStore } from '../../src/context/refs.ts';
import { ConversationContextStore } from '../../src/context/store/index.ts';
import type { ContextHeader } from '../../src/context/store/types.ts';
import { cleanupContextStoreDirectories, conversationId, fixture, mediaId } from './store-fixtures.ts';

afterAll(cleanupContextStoreDirectories);

const BUDGET = { contextWindow: 200_000, maxOutputTokens: 32_768, maxRetainedTokens: 100_000 };

function appendUser(contexts: ConversationContextStore, header: ContextHeader, content: string, estTokens = 10): void {
  contexts.append(header, {
    invocationId: null,
    isCheckpoint: true,
    estTokens,
    json: JSON.stringify({ role: 'user', content, timestamp: 1 }),
    role: 'user',
  });
}

test('a new system prompt keeps the transcript, its references, and its generation', async () => {
  const { store, loaded } = await fixture();
  try {
    const contexts = new ConversationContextStore(store);
    const refs = new ContextRefStore(store, { ttlHours: () => loaded.config.agent!.context!.ref_ttl_hours });
    const conversation = conversationId(store);
    const first = contexts.open(conversation, 'hash-a', { budget: BUDGET });
    appendUser(contexts, first.header, 'dropped');
    appendUser(contexts, first.header, 'kept');
    contexts.advanceHead(first.header, 2n);
    const media = mediaId(store, 0);
    const ref = refs.mediaRef(first.header, media, 2n);

    const second = contexts.open(conversation, 'hash-b', { budget: BUDGET });
    expect(second).toMatchObject({ rebuilt: null, replacedPromptHash: 'hash-a' });
    expect(second.header).toEqual({ ...first.header, systemPromptHash: 'hash-b' });
    expect(contexts.header(conversation)).toEqual(second.header);
    expect(contexts.retained(second.header).map((row) => row.seq)).toEqual([2n]);
    expect(refs.resolve(second.header, ref, 'media')?.mediaId).toBe(media);

    // The change is reported once; the next run already continues under it.
    expect(contexts.open(conversation, 'hash-b', { budget: BUDGET })).toMatchObject({
      rebuilt: null,
      replacedPromptHash: null,
    });
  } finally {
    store.close();
  }
});

test('a longer system prompt rebuilds a transcript that no longer fits beside it', async () => {
  const { store } = await fixture();
  try {
    const contexts = new ConversationContextStore(store);
    const conversation = conversationId(store);
    const first = contexts.open(conversation, 'hash-a', { budget: BUDGET });
    appendUser(contexts, first.header, 'long history', 90_000);

    // Same model window; the prompt alone took the room.
    const second = contexts.open(conversation, 'hash-b', { budget: { ...BUDGET, maxRetainedTokens: 80_000 } });
    expect(second).toMatchObject({ rebuilt: 'context_window', replacedPromptHash: null });
    expect(second.header).toMatchObject({ systemPromptHash: 'hash-b', headSeq: 1n, nextSeq: 1n });
    expect(second.header.generation).toBe(first.header.generation + 1n);
    expect(contexts.retained(second.header)).toEqual([]);
  } finally {
    store.close();
  }
});

test('a transcript stored in another format is rebuilt once', async () => {
  const { store } = await fixture();
  try {
    const contexts = new ConversationContextStore(store);
    const conversation = conversationId(store);
    const first = contexts.open(conversation, 'hash-a');
    appendUser(contexts, first.header, 'old format');
    store.db.prepare('UPDATE conversation_contexts SET format_version = format_version + 1').run();

    const second = contexts.open(conversation, 'hash-a');
    expect(second.rebuilt).toBe('context_format');
    expect(contexts.retained(second.header)).toEqual([]);
    expect(contexts.open(conversation, 'hash-a').rebuilt).toBeNull();
  } finally {
    store.close();
  }
});
