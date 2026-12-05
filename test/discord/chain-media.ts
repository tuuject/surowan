/**
 * The media side of the Discord chain: the real downloader and media service
 * over the fake CDN, the member profile reader, and the store avatars land in,
 * wired the way the composition root wires them.
 */
import { DiscordMediaClient } from '../../src/adapters/local-monolith/discord/media.ts';
import { createDiscordProfiles } from '../../src/adapters/local-monolith/discord/profiles.ts';
import { localImageAssets } from '../../src/capabilities/media/local-assets.ts';
import { MediaService } from '../../src/capabilities/media/index.ts';
import { ingestToolImage } from '../../src/capabilities/media/tool-image-store.ts';
import type { ToolImageStore } from '../../src/orchestration/agent-runtime/types.ts';
import type { ImHost } from '../../src/platform/im-host/index.ts';
import { KeyedSemaphore } from '../../src/platform/concurrency.ts';
import type { ConnectionFixture } from './connection-fixtures.ts';
import type { FakeDiscordRest } from './rest-fakes.ts';

/** What the chain's host, media service and runtime need to read and attach pictures. */
export function chainMedia(
  fixture: Pick<ConnectionFixture, 'store' | 'configStore' | 'secrets' | 'holder'>,
  rest: Pick<FakeDiscordRest, 'cdn'>,
): {
  readonly downloader: DiscordMediaClient;
  readonly media: MediaService;
  readonly profiles: NonNullable<ImHost['profiles']>;
  readonly toolImageStore: ToolImageStore;
} {
  const downloader = new DiscordMediaClient({
    transport: () => fixture.holder.transport(),
    fetch: rest.cdn.fetch,
  });
  const media = new MediaService({
    store: fixture.store,
    configStore: fixture.configStore,
    secrets: fixture.secrets,
    downloaders: { discord: downloader },
    modelGate: new KeyedSemaphore(),
  });
  const assets = localImageAssets(fixture.store.orm, fixture.configStore.current().config.data_dir);
  return {
    downloader,
    media,
    // Read per call, like the composition root's: with no instance there is nothing to read from.
    profiles: () =>
      fixture.holder.current === undefined
        ? undefined
        : createDiscordProfiles({
            store: fixture.store,
            transport: () => fixture.holder.transport(),
            fetch: rest.cdn.fetch,
          }),
    toolImageStore: (chatId, bytes, signal) => ingestToolImage(assets, chatId, bytes, signal),
  };
}
