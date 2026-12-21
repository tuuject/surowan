/**
 * The alarm tool names the platform its target lives on. Telegram's text is a
 * frozen surface, so the wording became host-dependent without moving a byte of
 * it, and a Discord conversation reads the same rules in its own words.
 */
import { afterAll, expect, test } from 'vitest';
import alarmPlugin from '../../src/plugins/alarm/index.ts';
import { loadPlugins } from '../../src/plugins/plugin.ts';
import { InvocationContextState } from '../../src/platform/invocation-context.ts';
import type { HostKind } from '../../src/platform/im-host/identity.ts';
import { cleanupTestDirectories, setup } from './fixtures.ts';

afterAll(async () => {
  await cleanupTestDirectories();
}, 30_000);

async function alarmTool(hostKind: HostKind) {
  const { store, config } = await setup();
  const context = new InvocationContextState({
    invocationId: 0n,
    conversationId: 0n,
    hostKind,
    language: 'zh-CN',
    hostChatId: 123456789n,
    internalChatId: 0n,
    threadId: 0n,
    completion: null,
  });
  const capabilities = loadPlugins([alarmPlugin]).capabilities(store, config, context, Date.now() + 60_000);
  const tool = capabilities.find((entry) => entry.tool.name === 'alarm')?.tool;
  if (tool === undefined) {
    throw new Error(`the alarm plugin is not mounted on ${hostKind}`);
  }
  return { tool, store };
}

test('a Telegram conversation reads the alarm contract exactly as it always did', async () => {
  const { tool, store } = await alarmTool('telegram');
  expect(tool.description).toContain(
    'target_user_id MUST be a visible Telegram user, normally the requester; you MUST NOT guess it.',
  );
  store.close();
});

test('a Discord conversation reads the same contract with its own platform', async () => {
  const { tool, store } = await alarmTool('discord');
  expect(tool.description).toContain(
    'target_user_id MUST be a visible Discord user, normally the requester; you MUST NOT guess it.',
  );
  expect(tool.description).not.toContain('Telegram');
  store.close();
});
