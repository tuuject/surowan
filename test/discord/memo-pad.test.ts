/**
 * The Memo Pad on a Discord Chat. Memo Pad rows belong to the internal Chat id,
 * so the only host-specific rule is the guard that refuses writes once the Chat
 * has left the configuration: it has to know a Discord channel is configured
 * under `discord.chats`, not look for it under Telegram and refuse every write.
 */
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import { MemoBlobStore } from '../../src/context/memo-pad/blobs.ts';
import { MemoPadStore } from '../../src/context/memo-pad/store.ts';
import {
  createMemoReadTools,
  createMemoWriteTools,
  type MemoToolEnvironment,
} from '../../src/context/memo-pad/tools/index.ts';
import { unavailableCapabilities } from '../../src/platform/invocation-context.ts';
import { memoPadEntries } from '../../src/store/schema/index.ts';
import { auditRows, runTool, toolNamed } from '../memo/fixtures.ts';
import { closeConnectionFixtures } from './chain-fixtures.ts';
import { openMemoryChain } from './memory-fixtures.ts';

afterEach(closeConnectionFixtures);

async function memoChain() {
  const memory = await openMemoryChain([{ who: 'alice', text: 'remember that I like tea', at: new Date() }]);
  const invocationId = memory.invocation();
  const memoPad = new MemoPadStore(memory.chain.store.orm);
  const environment: MemoToolEnvironment = {
    store: memory.chain.store,
    memoPad,
    blobs: new MemoBlobStore({ orm: memory.chain.store.orm, root: join(memory.chain.directory, 'memo-blobs') }),
    context: memory.context(invocationId),
    configStore: memory.chain.configStore,
    capabilities: unavailableCapabilities(),
    prepareImage: () => Promise.reject(new Error('images are not used by these tests')),
  };
  return {
    memory,
    invocationId,
    memoPad,
    tools: [...createMemoReadTools(environment), ...createMemoWriteTools(environment)],
  };
}

test('a Memo Pad write on a configured Discord channel is stored against its Chat and read back', async () => {
  const { memory, invocationId, memoPad, tools } = await memoChain();
  const added = await runTool(toolNamed(tools, 'add_memo'), 'call-add', {
    summary: 'alice likes tea',
    detail: 'Alice prefers oolong over coffee.',
  });
  expect(added.text).toMatch(/^Saved /);
  const rows = memory.chain.store.orm.select().from(memoPadEntries).all();
  expect(rows).toEqual([
    expect.objectContaining({
      chatId: memory.chatId,
      summary: 'alice likes tea',
      detail: 'Alice prefers oolong over coffee.',
    }),
  ]);
  const entryId = rows[0]?.id ?? '';
  expect(memoPad.get(entryId, memory.chatId)?.summary).toBe('alice likes tea');

  const read = await runTool(toolNamed(tools, 'read_memory'), 'call-read', { id: entryId });
  expect(read.text).toContain('Alice prefers oolong over coffee.');
  expect(auditRows(memory.chain.store, invocationId)).toEqual([
    { toolCallId: 'call-add', toolName: 'add_memo', state: 'success', errorCode: null },
    { toolCallId: 'call-read', toolName: 'read_memory', state: 'success', errorCode: null },
  ]);
  await memory.chain.closeChain();
});

test('a Memo Pad write is refused once the Discord channel leaves the configuration, and nothing is stored', async () => {
  const { memory, invocationId, tools } = await memoChain();
  const current = memory.chain.configStore.current();
  memory.chain.configStore.publish({
    ...current,
    config: { ...current.config, discord: { ...current.config.discord, chats: [] } },
  });
  await expect(
    runTool(toolNamed(tools, 'add_memo'), 'call-late', { summary: 'too late', detail: 'body' }),
  ).rejects.toThrow('This Chat is no longer configured; memory writes are refused');
  expect(
    memory.chain.store.orm.select().from(memoPadEntries).where(eq(memoPadEntries.summary, 'too late')).all(),
  ).toEqual([]);
  expect(auditRows(memory.chain.store, invocationId)).toEqual([
    { toolCallId: 'call-late', toolName: 'add_memo', state: 'error', errorCode: 'chat_removed' },
  ]);
  await memory.chain.closeChain();
});
