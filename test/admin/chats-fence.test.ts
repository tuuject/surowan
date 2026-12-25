/**
 * The combined Chat PATCH holds the launch fence only while it writes, and the
 * outer wrapper releases it even when the preflight throws: a leaked fence would
 * stop every Chat from launching.
 */
import { expect, test, vi } from 'vitest';
import { createChatsAdminHandler } from '../../src/ingress/admin/routes/chats.ts';
import { BUILTIN_SEARCH_PROVIDERS } from '../../src/platform/web-search.ts';
import { fixture, useLifecycleCleanup } from './chats-lifecycle-fixtures.ts';

vi.mock('../../src/orchestration/model-switch.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/orchestration/model-switch.ts')>();
  return {
    ...actual,
    invocationsLeavingModel: () => {
      throw new Error('preflight boom');
    },
  };
});

useLifecycleCleanup();

test('a throwing preflight still releases the launch fence', async () => {
  const f = await fixture(() => async () => ({ state: 'completed', reason: 'done' }));
  const release = vi.fn();
  const fence = vi.spyOn(f.scheduler, 'fenceLaunches').mockReturnValue(release);
  const handler = createChatsAdminHandler({
    searchProviders: BUILTIN_SEARCH_PROVIDERS,
    store: f.store,
    configStore: f.configStore,
    configReloader: f.reloader,
    secrets: undefined,
    memoBlobs: f.blobs,
    scheduler: f.scheduler,
  });
  const revision = await f.reloader.revision();
  const request = new Request('http://localhost/api/chats/123456789', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': revision },
    body: JSON.stringify({
      settings: { topic_ids: null, provider: 'vision', model: 'vision-model', thinking_level: 'off' },
    }),
  });
  await expect(handler.handle(request, ['chats', '123456789'])).rejects.toThrow('preflight boom');
  expect(fence).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});
