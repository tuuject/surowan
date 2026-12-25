/**
 * The image plugin on Discord: it contributes its capabilities to a Discord
 * conversation exactly when its service runs and is switched on for it, and
 * nothing otherwise. The plugin and its capabilities are the real
 * ones, mounted the way the composition root mounts them; the bridge is the one
 * fake, standing for the image service behind it.
 */
import { eq } from 'drizzle-orm';
import { afterEach, expect, test } from 'vitest';
import type { ImageToolBridge } from '../../src/plugins/image/bridge/index.ts';
import { toolCalls } from '../../src/store/schema/index.ts';
import { fakeToolBridge } from '../fixtures/image-plugin.ts';
import { closeConnectionFixtures, discordMessage, finish, MESSAGE_ID, sendCall } from './chain-fixtures.ts';
import { callCapability, openPluginChain } from './plugin-fixtures.ts';

afterEach(closeConnectionFixtures);

const bridge = (enabled: boolean): ImageToolBridge => fakeToolBridge({ enabledFor: () => enabled });

async function runListModels(image: ImageToolBridge | undefined) {
  const chain = await openPluginChain({}, image);
  const received = new Date();
  await chain.create(discordMessage({ id: MESSAGE_ID(1), content: 'draw something', timestamp: received }));
  const [invocationId] = chain.due(received);
  if (invocationId === undefined) {
    throw new Error('the message did not open an invocation');
  }
  await chain.run(invocationId, [callCapability('list_image_models', {}), sendCall({ text: 'ok' }), finish()]);
  const rows = chain.store.orm
    .select({ state: toolCalls.state, code: toolCalls.errorCode, result: toolCalls.resultText })
    .from(toolCalls)
    .where(eq(toolCalls.toolName, 'list_image_models'))
    .all();
  const executeRows = chain.store.orm
    .select({ state: toolCalls.state, code: toolCalls.errorCode })
    .from(toolCalls)
    .where(eq(toolCalls.toolName, 'execute'))
    .all();
  return { chain, rows, executeRows };
}

test('with the image bridge on, a Discord conversation reaches the image capabilities', async () => {
  const { chain, rows } = await runListModels(bridge(true));

  expect(rows).toEqual([
    { state: 'success', code: null, result: JSON.stringify({ models: [], total: 0, next_offset: null }) },
  ]);
  await chain.closeChain();
});

test('with no image bridge, or one switched off, the image plugin contributes nothing to Discord', async () => {
  for (const image of [undefined, bridge(false)]) {
    const { chain, rows, executeRows } = await runListModels(image);

    expect(rows).toEqual([]);
    expect(executeRows).toEqual([{ state: 'error', code: 'unknown_capability' }]);
    await chain.closeChain();
  }
});
