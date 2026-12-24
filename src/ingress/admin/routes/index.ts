import { join } from 'node:path';
import { MemoBlobStore } from '../../../context/memo-pad/blobs.ts';
import type { ImageBridge } from '../../../image/bridge/index.ts';
import type { ImageService } from '../../../image/service.ts';
import type { HostReadiness } from '../../../orchestration/host-scope.ts';
import type { BucketScheduler } from '../../../orchestration/scheduler/index.ts';
import { hostExecutionProfile } from '../../../platform/host-profile.ts';
import { ImConnectionRegistry } from '../../../platform/im-connection.ts';
import { BUILTIN_SEARCH_PROVIDERS } from '../../../platform/web-search.ts';
import { LongTaskService } from '../../../store/long-tasks/index.ts';
import type { WarningService } from '../../../store/warnings.ts';
import type { AdminAuth } from '../auth.ts';
import { createControlAdminHandler } from '../control.ts';
import type { PayloadClearResult } from '../developer.ts';
import { createImageAdminHandler } from '../image.ts';
import type { AdminServerOptions } from '../options.ts';
import { createInspectionAdminHandler } from '../inspection.ts';
import { createInvocationMediaReader } from '../invocation-media.ts';
import type { AdminPasskeys } from '../passkeys.ts';
import type { PlaygroundAdminDeps } from '../playground/index.ts';
import { createPlaygroundAdminHandler } from '../playground/index.ts';
import { createStaticAssetHandler } from '../static.ts';
import { createDiscordAdminHandler } from '../discord.ts';
import { createTelegramAdminHandler } from '../telegram.ts';
import { createWarningsAdminHandler } from '../warnings.ts';
import { createAdminsAdminHandler } from './admins.ts';
import { createAdminAuthHandler } from './auth.ts';
import { createChatsAdminHandler } from './chats.ts';
import { createDecisionGateAdminHandler } from './decision-gate.ts';
import { createDictionaryAdminHandler } from './dictionary.ts';
import { createGroupMemoryAdminHandler } from './group-memory.ts';
import { createImageAdminRoutes } from './image.ts';
import { createKeychainAdminRoutes } from './keychain.ts';
import { createLiveAdminHandler } from './live.ts';
import { createMemoryAdminHandler } from './memory.ts';
import { createMouthpieceAdminHandler } from './mouthpiece.ts';
import { createMcpServersAdminRoutes } from './mcp-servers.ts';
import { createPlaygroundAdminRoutes } from './playground.ts';
import { createPromptsAdminHandler } from './prompts.ts';
import { createProvidersAdminHandler } from './providers.ts';
import { createRecurringAlarmsAdminHandler } from './recurring-alarms.ts';
import { createSearchAdminRoutes } from './search.ts';
import { createStickerSetsAdminHandler } from './sticker-sets.ts';
import { createTuningAdminHandler } from './tuning.ts';

export interface AdminRoutesDeps {
  readonly options: AdminServerOptions;
  /** The resolved panel bundle directory. */
  readonly staticDir: string;
  readonly auth: AdminAuth;
  readonly passkeys: AdminPasskeys | undefined;
  readonly oauth: import('../oauth/index.ts').McpOAuth | undefined;
  /** Aborted when admin stops; joined with the host's shutdown signal. */
  readonly healthSignal: AbortSignal;
  readonly healthChecks: Set<Promise<unknown>>;
  /** Live in-flight mouthpiece drafts; `stop()` awaits them like the health checks. */
  readonly mouthpieceDrafts: Set<Promise<unknown>>;
  /** Shared with the scheduler and login path; the panel may fall back to its own instance. */
  readonly warnings: WarningService;
  /** The in-flight debug payload cleanup, shared with `stop()`. */
  readonly payloadClear: {
    current(): Promise<PayloadClearResult> | undefined;
    set(value: Promise<PayloadClearResult> | undefined): void;
  };
}

/**
 * The composition root of the `/api` route groups. Every group is built once
 * here and receives its live collaborators by reference, so no group reaches
 * back into `AdminServer`.
 */
export function createAdminRoutes(deps: AdminRoutesDeps) {
  const {
    options,
    auth,
    passkeys,
    oauth,
    healthSignal,
    healthChecks,
    mouthpieceDrafts,
    payloadClear,
    staticDir,
    warnings,
  } = deps;
  const reloader = options.configReloader;
  const secrets = options.secrets;
  const scheduler: BucketScheduler | undefined = options.scheduler;
  const imageBridge: ImageBridge | undefined = options.imageBridge;
  const imageService: ImageService | undefined = options.imageService;
  const playgroundDeps: PlaygroundAdminDeps | undefined = options.playground;
  // Tests and standalone panels may have no connection manager; a fresh registry
  // reports every namespace as disabled, which is the truthful default.
  const connections = options.connections ?? new ImConnectionRegistry();
  // A room is always ready; Telegram only while its connection can run work.
  const isHostReady: HostReadiness = (host) =>
    hostExecutionProfile(host).connection === 'none' || connections.isReady(host);
  const tasks = options.tasks ?? new LongTaskService(options.store.orm, () => scheduler?.wake());
  const image =
    imageService === undefined || imageBridge === undefined
      ? undefined
      : createImageAdminHandler({
          service: imageService,
          bridge: imageBridge,
          timezone: () => options.configStore.current().config.timezone,
        });
  const playground = playgroundDeps === undefined ? undefined : createPlaygroundAdminHandler(playgroundDeps);
  const memoBlobs =
    options.memoBlobs ??
    new MemoBlobStore({
      orm: options.store.orm,
      root: join(options.configStore.current().config.data_dir, 'images', 'memo-blobs'),
    });
  const readInvocationMedia =
    options.mediaDownloaders === undefined
      ? undefined
      : createInvocationMediaReader({
          orm: options.store.orm,
          downloaders: options.mediaDownloaders,
          shutdownSignal: options.shutdownSignal ?? new AbortController().signal,
        });

  return {
    auth: createAdminAuthHandler({
      auth,
      passkeys,
      oauth,
      orm: options.store.orm,
      secrets,
      configStore: options.configStore,
    }),
    control: createControlAdminHandler({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
      scheduler,
      tasks,
      modelSwitcher: options.modelSwitcher,
      requestRestart: options.requestRestart,
      isHostReady,
    }),
    tuning: createTuningAdminHandler({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
      payloadClear,
    }),
    dictionary: createDictionaryAdminHandler({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
      modelSwitcher: options.modelSwitcher,
    }),
    memory: createMemoryAdminHandler({
      store: options.store,
      memoBlobs,
    }),
    groupMemory: createGroupMemoryAdminHandler({ store: options.store, configStore: options.configStore }),
    recurringAlarms: createRecurringAlarmsAdminHandler({
      store: options.store,
      configStore: options.configStore,
      recurring: options.recurringAlarms,
    }),
    admins: createAdminsAdminHandler({ configReloader: reloader, secrets }),
    stickerSets: createStickerSetsAdminHandler({ orm: options.store.orm, configReloader: reloader, secrets }),
    providers: createProvidersAdminHandler({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
      healthSignal,
      healthChecks,
    }),
    chats: createChatsAdminHandler({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
      memoBlobs,
      searchProviders: options.searchProviders ?? BUILTIN_SEARCH_PROVIDERS,
      ...(scheduler === undefined ? {} : { scheduler }),
    }),
    decisionGate: createDecisionGateAdminHandler({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
    }),
    prompts: createPromptsAdminHandler({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
      scheduler,
    }),
    mouthpiece: createMouthpieceAdminHandler({
      store: options.store,
      configStore: options.configStore,
      secrets,
      stopSignal: healthSignal,
      drafts: mouthpieceDrafts,
    }),
    playground: createPlaygroundAdminRoutes({ playground, scheduler }),
    image: createImageAdminRoutes({
      image,
      bridge: imageBridge,
      service: imageService,
      configStore: options.configStore,
      store: options.store,
      configReloader: reloader,
      secrets,
    }),
    telegram: createTelegramAdminHandler({
      connections,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
    }),
    discord: createDiscordAdminHandler({
      connections,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
    }),
    keychain: createKeychainAdminRoutes({ configReloader: reloader, secrets }),
    live: createLiveAdminHandler({
      orm: options.store.orm,
      auth,
      stopSignal: healthSignal,
      ...(options.liveStreams === undefined ? {} : { options: options.liveStreams }),
    }),
    inspection: createInspectionAdminHandler({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
      replayInvocation: options.replayInvocation,
      replayPreflight: options.replayPreflight,
      invocationPrompts: options.invocationPrompts,
      readInvocationMedia,
      isHostReady,
    }),
    warnings: createWarningsAdminHandler({
      warnings,
      store: options.store,
      configStore: options.configStore,
      connections,
      ...(options.mcpServerStates === undefined ? {} : { mcpServerStates: options.mcpServerStates }),
      ...(secrets === undefined ? {} : { secrets }),
    }),
    search: createSearchAdminRoutes({
      configReloader: reloader,
      secrets,
      configStore: options.configStore,
      searchProviders: options.searchProviders ?? BUILTIN_SEARCH_PROVIDERS,
    }),
    mcpServers: createMcpServersAdminRoutes({
      store: options.store,
      configStore: options.configStore,
      configReloader: reloader,
      secrets,
      searchProviders: options.searchProviders ?? BUILTIN_SEARCH_PROVIDERS,
      ...(options.mcpServerStates === undefined ? {} : { mcpServerStates: options.mcpServerStates }),
      ...(options.mcpServerTools === undefined ? {} : { mcpServerTools: options.mcpServerTools }),
    }),
    static: createStaticAssetHandler({ staticDir }),
  };
}

export type AdminRoutes = ReturnType<typeof createAdminRoutes>;
