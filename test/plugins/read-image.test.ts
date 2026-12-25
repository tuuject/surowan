import { afterEach, expect, test } from 'vitest';
import { createHostTooling } from '../../src/adapters/local-monolith/host-tooling.ts';
import type { MediaService } from '../../src/capabilities/media/index.ts';
import type { MemoBlobStore } from '../../src/context/memo-pad/blobs.ts';
import { MemoPadStore } from '../../src/context/memo-pad/store.ts';
import { unavailableCapabilities } from '../../src/platform/invocation-context.ts';
import { definePlugin, type InvocationScope, loadPlugins } from '../../src/plugins/plugin.ts';
import { ctx } from '../tasks/fixtures.ts';
import { cleanupTaskRuntime, setup } from '../tasks/runtime-fixtures.ts';

afterEach(cleanupTaskRuntime);

test('a plugin reads only pictures the current Conversation was shown', async () => {
  const f = await setup();
  let scope: InvocationScope | undefined;
  const prepared: bigint[] = [];
  const media: Pick<MediaService, 'createReadImageTool' | 'prepareInputImage'> = {
    createReadImageTool: () => ({ name: 'read_image' }) as never,
    prepareInputImage: async (mediaId) => {
      prepared.push(mediaId);
      return { base64: 'cGljdHVyZQ==', mime: 'image/png' };
    },
  };
  const tooling = createHostTooling({
    store: f.store,
    configStore: f.configStore,
    plugins: loadPlugins([
      definePlugin({
        id: 'capture',
        hosts: ['telegram'],
        capabilities: (given) => {
          scope = given;
          return [];
        },
      }),
    ]),
    media: media as MediaService,
    memoPad: new MemoPadStore(f.store.orm),
    memoBlobs: {} as MemoBlobStore,
    tasks: f.tasks,
  });
  tooling.capabilityTools(ctx(1n, { invocationId: 0n }), Date.now() + 1_000, {
    ...unavailableCapabilities(),
    resolveMedia: (ref) => (ref === 'img_shown' ? 7n : undefined),
  });
  const { signal } = new AbortController();
  expect(await scope!.readImage!('img_shown', signal)).toEqual({ base64: 'cGljdHVyZQ==', mime: 'image/png' });
  expect(await scope!.readImage!('img_foreign', signal)).toBeUndefined();
  expect(await scope!.readImage!('toolimg_foreign', signal)).toBeUndefined();
  expect(prepared).toEqual([7n]);
});
