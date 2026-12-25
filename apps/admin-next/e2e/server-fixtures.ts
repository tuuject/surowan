/**
 * The synthetic data every spec file starts from: the real `SqliteStore` with
 * the shared admin fixture, plus the playground rooms and the room runtime the
 * playground specs release messages into.
 */
import { join } from 'node:path';
import { fauxProvider } from '@earendil-works/pi-ai';
import type { LoadedConfig } from '../../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../../src/adapters/local-monolith/database.ts';
import { createHostTooling } from '../../../src/adapters/local-monolith/host-tooling.ts';
import { createPlaygroundHost } from '../../../src/adapters/local-monolith/playground/index.ts';
import { resolveConversation } from '../../../src/adapters/local-monolith/runtime/support.ts';
import {
  BUNDLED_SYSTEM_RESOURCES_DIR,
  FileSystemResources,
} from '../../../src/adapters/local-monolith/system-resources.ts';
import { MediaService } from '../../../src/capabilities/media/index.ts';
import { PlaygroundAssetStore } from '../../../src/capabilities/media/local-assets.ts';
import { MemoBlobStore } from '../../../src/context/memo-pad/blobs.ts';
import { MemoPadStore } from '../../../src/context/memo-pad/store.ts';
import { PlaygroundIngress } from '../../../src/ingress/playground.ts';
import { createCoreRuntime } from '../../../src/orchestration/runtime.ts';
import { KeyedSemaphore } from '../../../src/platform/concurrency.ts';
import { RuntimeConfigurationStore } from '../../../src/platform/runtime-config.ts';
import { SecretStore } from '../../../src/platform/secrets.ts';
import { BUILTIN_PLUGINS } from '../../../src/plugins/builtin.ts';
import { loadPlugins } from '../../../src/plugins/plugin.ts';
import { LongTaskService } from '../../../src/store/long-tasks/index.ts';
import { PlaygroundStore } from '../../../src/store/playground/index.ts';
import { recordPromptVersionsFromConfig } from '../../../src/store/prompt-versions.ts';
import { seedAdminFixture } from '../../../test/fixtures/admin-seed.ts';
import { seedAdminBulkRows } from '../../../test/fixtures/admin-seed-bulk.ts';
import { seedAdminChatRun } from '../../../test/fixtures/admin-seed-chat-run.ts';
import { seedAdminWarnings } from '../../../test/fixtures/admin-seed-context.ts';
import { seedAdminToolImages } from '../../../test/fixtures/admin-tool-images.ts';
import { fauxRegistry } from '../../../test/helpers.ts';
import { requestedDocsSeed } from './docs-locale.ts';
import { localizeAdminSeed, normalizeDocsInstance } from './docs-locale-normalize.ts';
import { seedRecentCosts } from './server-costs.ts';
import { discordFixtureRequested, seedDiscordRows } from './server-discord.ts';
import { seedDocsChat, seedDocsRuns } from './server-docs.ts';
import {
  nudgeRoomScheduler,
  setPlaygroundModel,
  setPlaygroundSeed,
  setRoomFaux,
  setRoomRuntime,
  wakeRoomScheduler,
} from './server-rooms.ts';
import { state } from './server-state.ts';

export interface Fixtures {
  readonly store: SqliteStore;
  readonly playgroundStore: PlaygroundStore;
  readonly playgroundAssets: PlaygroundAssetStore;
  readonly playgroundIngress: PlaygroundIngress;
}

export async function openFixtures(loaded: LoadedConfig, directory: string): Promise<Fixtures> {
  const store = await SqliteStore.open(loaded.config);
  // Published before anything is seeded: a shutdown signal that lands mid-boot
  // must still find the open store to close.
  state.store = store;
  const seed = seedAdminFixture(store);
  const docs = requestedDocsSeed();
  if (process.env.E2E_MCP_IMAGES === '1') {
    await seedAdminToolImages(store, loaded.config.data_dir, seed);
  }
  seedAdminBulkRows(store);
  // The docs instance keeps its runs to the ones its screenshots document.
  if (docs === null) {
    seedAdminChatRun(store);
  }
  seedAdminWarnings(store.orm);
  if (docs !== null) {
    // Docs screenshots get the same rows in the documentation language (after
    // the bulk rows exist, so their senders are localized too) on a healthy
    // instance; the shared fixture (no `E2E_SEED_LOCALE`) keeps the English
    // placeholders and its failing rows. The docs-only rows land last: the
    // healthy-instance normalization must not rewrite the failed run the
    // Resume shot documents.
    localizeAdminSeed(store, seed, docs);
    normalizeDocsInstance(store);
    seedDocsChat(store, docs);
    // The failed and tool-using runs are only on screen in the specs that ask
    // for them, so the healthy overview stays healthy everywhere else.
    if (process.env.E2E_DOCS_RUNS === '1') {
      seedDocsRuns(store, docs);
    }
  }
  // The Costs page's chart reads the last 30 days; the shared fixture's ledger rows are months old.
  // A localized instance gets them too, after localization, so their Chat snapshots carry its titles.
  seedRecentCosts(store.orm);
  // The Discord screenshot and QA runs add the stored side of a Discord section (see `server-discord.ts`).
  if (discordFixtureRequested()) {
    await seedDiscordRows(store);
  }
  // The playground specs drive the real room store: two rooms, one of them with
  // an admitted (held) message, so the timeline, the counters and the
  // per-room isolation all have something to show.
  const playgroundStore = new PlaygroundStore(store.orm);
  const playgroundAssets = new PlaygroundAssetStore({
    orm: store.orm,
    root: join(directory, 'images', 'playground'),
  });
  // The room runtime: the same AgentRuntime/Scheduler/Context path the product
  // runs, with a fake model provider so a Release can be observed end to end
  // without a network. Telegram-only services (stickers, MCP) are genuinely
  // absent here, exactly as in a process with Telegram disabled.
  // The room runtime gets its own provider identity so the fixture's Telegram
  // runs (which name the product's agent model) can never consume the scripted
  // room turns: they fail fast at model resolution instead.
  const faux = fauxProvider({
    provider: 'playground-e2e',
    models: [{ id: 'playground-model', input: ['text'], contextWindow: 200_000, maxTokens: 32_768 }],
  });
  setRoomFaux(faux);
  // The bot identity and the humans in the room are localized with the rest of
  // the docs seed, so a Chinese screenshot never shows an English member name.
  const playground = docs?.playground ?? {
    botName: 'Playground Bot',
    memberName: 'Ada',
    rooms: [
      { title: 'E2E Room', message: 'first room message' },
      { title: 'E2E Second Room', message: 'second room message' },
    ],
    reply: 'room run finished without sending',
  };
  setPlaygroundModel([{ text: playground.reply }]);
  const runtimeConfigStore = new RuntimeConfigurationStore({
    config: {
      ...loaded.config,
      agent: { ...loaded.config.agent, provider: 'playground-e2e', model: 'playground-model' },
    },
    hash: 'e2e-playground',
    ...fauxRegistry(faux),
  });
  const runtimeSecrets = new SecretStore();
  const runtimePlugins = loadPlugins(BUILTIN_PLUGINS, {});
  const runtimeResources = await FileSystemResources.load(
    BUNDLED_SYSTEM_RESOURCES_DIR,
    runtimePlugins.skillDirectories,
  );
  const roomHost = createPlaygroundHost({
    store,
    self: { displayName: playground.botName },
    pictures: playgroundAssets,
    sendRate: () => ({ sendsPerWindow: 20, windowSeconds: 60 }),
  });
  // The harness's room runtime is a scheduler bound to the playground host: it must not
  // complete the synthetic Telegram fixture's overdue timers, which exist to be
  // rendered, not executed. The core runtime requires the same host set here.
  const runtimeTasks = new LongTaskService(store.orm, () => nudgeRoomScheduler(), ['playground']);
  const roomMedia = new MediaService({
    store,
    configStore: runtimeConfigStore,
    secrets: runtimeSecrets,
    downloaders: {},
    modelGate: new KeyedSemaphore(),
    localAssets: playgroundAssets,
  });
  const roomTooling = createHostTooling({
    store,
    configStore: runtimeConfigStore,
    plugins: runtimePlugins,
    media: roomMedia,
    memoPad: new MemoPadStore(store.orm),
    memoBlobs: new MemoBlobStore({
      orm: store.orm,
      root: join(runtimeConfigStore.current().config.data_dir, 'images', 'memo-blobs'),
    }),
    tasks: runtimeTasks,
  });
  setRoomRuntime(
    createCoreRuntime({
      store,
      configStore: runtimeConfigStore,
      secrets: runtimeSecrets,
      hosts: { playground: roomHost },
      conversation: (target) => resolveConversation(store, target),
      bot: { id: 1n, displayName: playground.botName, username: null },
      systemResources: runtimeResources,
      capabilityTools: roomTooling.capabilityTools,
      additionalTools: roomTooling.additionalTools,
      skillVisibility: roomTooling.skillVisible,
      tasks: runtimeTasks,
    }),
  );
  const playgroundIngress = new PlaygroundIngress(store.orm, {
    assets: playgroundAssets,
    onQueued: () => wakeRoomScheduler(),
  });
  const seededRooms: { id: string; title: string }[] = [];
  for (const room of playground.rooms) {
    const created = playgroundStore.createRoom({
      title: room.title,
      members: [{ name: playground.memberName, role: 'admin' }],
    });
    await playgroundIngress.submit(created.chatId, {
      requestKey: `e2e-${created.chatId.toString()}`,
      senderId: created.members[0]?.senderId,
      text: room.message,
    });
    seededRooms.push({ id: created.chatId.toString(), title: room.title });
  }
  setPlaygroundSeed(seededRooms);
  // E2E-only fixture tweak: the shared seed keeps `thinking_text = ''` because
  // some historical-replay tests build pre-030 tables; the panel meanwhile
  // gets one assistant row with CoT text to assert the separated display.
  store.db
    .prepare('UPDATE agent_messages SET thinking_text = ? WHERE invocation_id = ? AND role = ? AND sequence_no = ?')
    .run('cot that never reached an answer', seed.invocationB, 'assistant', 1n);
  // Production records the starting prompt versions at startup; mirror that so
  // the Prompts page has history to show.
  recordPromptVersionsFromConfig(store.orm, loaded.config);
  return { store, playgroundStore, playgroundAssets, playgroundIngress };
}
