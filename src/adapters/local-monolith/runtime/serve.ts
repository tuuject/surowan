/**
 * Startup phases of `serve`: the environment and the services behind it, built
 * in the order the composition root used to build them inline. Each phase
 * returns what the next one consumes and publishes its teardown handles on the
 * shared serve state; the contracts between phases live here.
 */
import { join } from 'node:path';
import { McpManager } from '../../../capabilities/mcp/index.ts';
import type { MediaDownloader } from '../../../capabilities/media/download.ts';
import { MediaService } from '../../../capabilities/media/index.ts';
import { PlaygroundAssetStore } from '../../../capabilities/media/local-assets.ts';
import { ingestToolImage } from '../../../capabilities/media/tool-image-store.ts';
import { StickerService } from '../../../capabilities/stickers/index.ts';
import { SleepingService } from '../../../context/group-memory/sleeping.ts';
import { MemoBlobStore } from '../../../context/memo-pad/blobs.ts';
import { MemoPadStore } from '../../../context/memo-pad/store.ts';
import { createImageBridge, type ImageBridge } from '../../../image/bridge/index.ts';
import { generationEligibilityForHosts } from '../../../image/host-eligibility.ts';
import { createImageService, type ImageService } from '../../../image/service.ts';
import { PlaygroundIngress } from '../../../ingress/playground.ts';
import { TelegramIngestion } from '../../../ingress/telegram-ingestion/index.ts';
import type { ToolImageStore } from '../../../orchestration/agent-runtime/types.ts';
import type { HostReadiness } from '../../../orchestration/host-scope.ts';
import { KeyedSemaphore } from '../../../platform/concurrency.ts';
import { ImConnectionRegistry } from '../../../platform/im-connection.ts';
import { type HostKind, unreachableHostKind } from '../../../platform/im-host/identity.ts';
import type { ImHost } from '../../../platform/im-host/index.ts';
import { AgentModelSwitcher } from '../../../platform/models/switch.ts';
import { buildModelRegistry } from '../../../platform/providers.ts';
import { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import { WARNING_READ_RETENTION_DAYS as DEFAULT_WARNING_READ_RETENTION_DAYS } from '../../../platform/warning-catalog.ts';
import { BUILTIN_PLUGINS } from '../../../plugins/builtin.ts';
import { type LoadedPlugins, loadPlugins } from '../../../plugins/plugin.ts';
import { LongTaskService } from '../../../store/long-tasks/index.ts';
import { PlaygroundStore } from '../../../store/playground/index.ts';
import { recordPromptVersionsFromConfig } from '../../../store/prompt-versions.ts';
import { RecurringAlarmService } from '../../../store/recurring-alarms/index.ts';
import { WarningService } from '../../../store/warnings.ts';
import { jarEntryDigests, mcpServerKeyDigests } from '../config/reload-digests.ts';
import { ServeLock, SqliteStore, stopRunningInstance, watchStopRequests } from '../database.ts';
import { BUNDLED_MANUAL_DIR, bundledManualSpace, FileSystemDocSpaces } from '../doc-spaces.ts';
import { createHostTooling, type HostTooling } from '../host-tooling.ts';
import { CronerScheduleEngine } from '../recurring-schedule.ts';
import { BUNDLED_SYSTEM_RESOURCES_DIR, FileSystemResources } from '../system-resources.ts';
import { DiscordReadiness } from '../discord/connection-support.ts';
import { DiscordConnectionManager } from '../discord/index.ts';
import { DiscordInstanceHolder } from '../discord/instance.ts';
import { TelegramReadiness } from '../telegram/connection-support.ts';
import type { TelegramHost } from '../telegram/host.ts';
import { TelegramConnectionManager } from '../telegram/index.ts';
import { ForwardingTelegramMedia, TelegramInstanceHolder } from '../telegram/instance.ts';
import { RetentionCleanup } from './retention.ts';
import { logEvent, type ServeContext } from './support.ts';

/** The identity a Bot reports for itself; absent while Telegram is not connected. */
export type { TelegramIdentity } from '../telegram/instance.ts';

/** What the environment phase produced: the open store and the connection registry. */
export interface ServeEnvironment {
  readonly store: SqliteStore;
  readonly connections: ImConnectionRegistry;
}

/** Every live object the running phases share, built once and passed by reference. */
export interface ServeServices {
  readonly store: SqliteStore;
  readonly imageService: ImageService;
  readonly imageBridge: ImageBridge;
  readonly configStore: RuntimeConfigurationStore;
  /** SecretRef digests the startup registry was built from; seeds rotation detection. */
  readonly providerKeyDigests: Readonly<Record<string, string>>;
  /** Per-entry digests of the startup configuration's jar references. */
  readonly jarDigests: Readonly<Record<string, string>>;
  /** Per-MCP-alias digests of the startup configuration's jar references. */
  readonly mcpServerKeyDigests: Readonly<Record<string, string>>;
  readonly modelSwitcher: AgentModelSwitcher;
  /** The one slot the Telegram adapters read; empty while Telegram is stopped. */
  readonly telegram: TelegramInstanceHolder;
  /** Owns every grammY instance this process ever starts. */
  readonly telegramConnection: TelegramConnectionManager;
  /** The one slot the Discord adapters read; empty while Discord is stopped. */
  readonly discord: DiscordInstanceHolder;
  /** Owns every Discord Gateway session this process ever starts. */
  readonly discordConnection: DiscordConnectionManager;
  /** Live per-namespace connection state, shared by the panel and the Scheduler. */
  readonly connections: ImConnectionRegistry;
  /** Whether one host may execute work right now. */
  readonly isHostReady: HostReadiness;
  readonly modelGate: KeyedSemaphore;
  readonly playgroundAssets: PlaygroundAssetStore;
  /**
   * One storage path for every tool-obtained picture: MCP results, member
   * avatars and web_fetch images all land as Chat-owned local assets.
   */
  readonly toolImageStore: ToolImageStore;
  readonly media: MediaService;
  readonly mediaClient: MediaDownloader;
  readonly mcpManager: McpManager;
  readonly tasks: LongTaskService;
  /** Admin-defined schedules; a timer source of `tasks`. */
  readonly recurringAlarms: RecurringAlarmService;
  readonly warnings: WarningService;
  /** Background group-memory consolidation; inert unless a Chat enables it. */
  readonly sleeping: SleepingService;
  readonly playgroundStore: PlaygroundStore;
  readonly playgroundIngress: PlaygroundIngress;
  readonly plugins: LoadedPlugins;
  readonly systemResources: FileSystemResources;
  readonly skillVisibleForHost: HostTooling['skillVisible'];
  readonly capabilityTools: HostTooling['capabilityTools'];
  readonly additionalTools: HostTooling['additionalTools'];
  readonly mcpSkills: HostTooling['mcpSkills'];
}

/** The transports this process exposes. */
export interface ServeHosts {
  readonly telegramHost: TelegramHost;
  readonly playgroundHost: ImHost;
  readonly discordHost: ImHost;
}

/** Construction result of the startup phases, as the run phases receive it. */
export interface ServeAssembly extends ServeServices, ServeHosts {}

/**
 * Resolves the token and takes ownership of the data directory: the takeover,
 * the serve lock, the stop watcher and the store all belong to this phase.
 */
export async function openServeEnvironment(session: ServeContext): Promise<ServeEnvironment> {
  const { loaded, takeover, state } = session;
  // One registry per process. Nothing has opened a connection yet, so every IM
  // namespace starts disabled; the connection manager publishes each transition.
  // The token itself is resolved by that manager, never here: a token that
  // cannot be read is a connection state, not a startup failure.
  const connections = new ImConnectionRegistry();
  if (takeover) {
    // Stop the incumbent only once this process knows it can start at all:
    // the config, its permissions and the bot token are checked by now.
    const stopped = await stopRunningInstance(loaded.config.data_dir);
    logEvent('takeover_completed', { stopped: stopped !== null, stopped_pid: stopped?.pid ?? null });
  }
  state.lock = await ServeLock.acquire(loaded.config.data_dir);
  state.stopWatcher = watchStopRequests(loaded.config.data_dir, () => {
    logEvent('takeover_requested');
    session.shutdown();
  });
  state.store = await SqliteStore.open(loaded.config);
  const openedStore = state.store;
  // The startup load is the first place a hand-edited prompt file becomes
  // visible to the process; record the starting versions before any apply.
  recordPromptVersionsFromConfig(openedStore.orm, loaded.config);
  return { store: openedStore, connections };
}

/**
 * Builds everything that hangs off the store and the image service: the
 * Telegram bot, media, stickers, MCP, long tasks, the room write path, the
 * plugin set and the tool wiring the hosts share.
 */
export async function startServeServices(session: ServeContext, environment: ServeEnvironment): Promise<ServeServices> {
  const { loaded, secrets, state } = session;
  const { store, connections } = environment;
  const openedStore = store;
  // Hosts are fixed for the process lifetime. Whether one may execute work is a
  // live question answered by `isHostReady`; a Telegram or Discord that is
  // disabled, still connecting or misconfigured keeps its work in place instead
  // of having the whole host disappear from the Scheduler and the image worker.
  // The gate also covers the window in which an instance is being replaced.
  const servedHosts: readonly HostKind[] = ['telegram', 'playground', 'discord'];
  const telegramReadiness = new TelegramReadiness(connections);
  const discordReadiness = new DiscordReadiness(connections);
  const isHostReady: HostReadiness = (host) => {
    switch (host) {
      case 'telegram':
        return telegramReadiness.isReady();
      case 'discord':
        return discordReadiness.isReady();
      case 'playground':
        return true;
      default:
        return unreachableHostKind(host);
    }
  };
  const imageEligible = generationEligibilityForHosts(openedStore, servedHosts, isHostReady);
  const imageService = createImageService(openedStore, loaded.config, {
    logger: { warn: (message) => logEvent('image_service_warning', { message }) },
    executionEligibility: imageEligible,
  });
  state.imageService = imageService;
  try {
    imageService.publishConfig(await imageService.prepareConfig(loaded.config, secrets));
  } catch (error) {
    // Image generation is optional; an unusable snapshot must not stop the bot.
    logEvent('image_service_warning', {
      message: secrets.redact(error instanceof Error ? error.message : String(error)),
    });
  }
  logEvent('image_service_started', {
    image_dir: imageService.imageDir,
    enabled: imageService.core.config.hasValidConfig(),
  });
  if (loaded.warnings.length > 0) {
    logEvent('config_warnings', { warnings: loaded.warnings.join(' | ') });
  }
  // The registry is built once here and republished by every reload; the
  // configuration and its models always travel together. The digests seed the
  // reloader's rotation detection, so its first apply reuses connections the
  // startup build already resolved.
  const registry = await buildModelRegistry(loaded.config, null, secrets);
  const jarDigests = await jarEntryDigests(loaded.config, secrets);
  const mcpDigests = await mcpServerKeyDigests(loaded.config, secrets);
  const configStore = new RuntimeConfigurationStore({ config: loaded.config, hash: loaded.hash, ...registry });
  const warnings = new WarningService(openedStore.orm);
  warnings.start({
    retentionDays: () =>
      configStore.current().config.retention.warning_read_days ?? DEFAULT_WARNING_READ_RETENTION_DAYS,
  });
  state.warnings = warnings;
  const modelSwitcher = new AgentModelSwitcher(configStore);
  // The slot every Telegram adapter reads. It stays empty while Telegram is
  // disabled, misconfigured or being replaced; the connection manager fills it
  // only for a live instance.
  const telegram = new TelegramInstanceHolder();
  const modelGate = new KeyedSemaphore();
  // One downloader for the process lifetime: it follows the current instance,
  // and refuses explicitly when there is none. Room media is read from its own
  // local assets, so that refusal is unreachable for a room.
  const mediaClient: MediaDownloader = new ForwardingTelegramMedia(telegram);
  const playgroundAssets = new PlaygroundAssetStore({
    orm: openedStore.orm,
    root: join(configStore.current().config.data_dir, 'images', 'playground'),
  });
  const toolImageStore: ToolImageStore = (chatId, bytes, signal) =>
    ingestToolImage(playgroundAssets, chatId, bytes, signal);
  const media = new MediaService({
    store,
    configStore,
    secrets,
    downloaders: { telegram: mediaClient },
    modelGate,
    localAssets: playgroundAssets,
  });
  // Telegram itself is not built here: the manager starts, replaces and stops
  // instances while the process lives, so the sticker worker follows whatever
  // instance is current instead of being captured at assembly time.
  const telegramConnection = new TelegramConnectionManager({
    store: openedStore,
    configStore,
    secrets,
    connections,
    readiness: telegramReadiness,
    holder: telegram,
    createIngestion: (me) => new TelegramIngestion(openedStore, configStore, me),
    createStickers: (api) => new StickerService({ store, config: () => configStore.current().config, api, media }),
    stopActivity: () => state.host?.activity.stopAll(),
    abortInvocations: (ids, reason) => state.scheduler?.abortInvocations(ids, reason) ?? 0,
    // A backlog pass commits queued work while the Scheduler is gated; the
    // moment the gate opens, the loop must see it instead of sleeping.
    onSettled: () => state.scheduler?.wake(),
  });
  state.telegramConnection = telegramConnection;
  // Discord is the same shape: the manager starts, replaces and stops Gateway
  // sessions while the process lives. `createLink` is left to the manager's own
  // default (the real SDK); a test that needs a fake constructs the manager
  // itself.
  const discord = new DiscordInstanceHolder();
  const discordConnection = new DiscordConnectionManager({
    store: openedStore,
    configStore,
    secrets,
    connections,
    readiness: discordReadiness,
    holder: discord,
    stopActivity: () => state.discordHost?.activity.stopAll(),
    abortInvocations: (ids, reason) => state.scheduler?.abortInvocations(ids, reason) ?? 0,
    onSettled: () => state.scheduler?.wake(),
  });
  state.discordConnection = discordConnection;
  // MCP does not belong to any one host: it is always constructed and started,
  // whether or not this process holds a Telegram instance.
  const mcpManager = new McpManager(store, loaded.config, secrets, logEvent);
  state.mcp = mcpManager;
  const memoPad = new MemoPadStore(openedStore.orm);
  const memoBlobs = new MemoBlobStore({
    orm: openedStore.orm,
    root: join(loaded.config.data_dir, 'images', 'memo-blobs'),
  });
  memoPad.purgeExpired();
  await memoBlobs.sweep();
  await playgroundAssets.sweep();
  // The online-retention sweep belongs to `serve`, not to `backup`: it runs
  // once here — before the Scheduler exists — and then every 24 hours, always
  // against the currently published configuration, so a changed
  // `retention.online_days` reaches the next run without a restart.
  const retention = new RetentionCleanup(openedStore.orm, () => configStore.current().config);
  retention.start();
  state.retention = retention;
  const tasks = new LongTaskService(openedStore.orm, () => state.scheduler?.wake(), servedHosts);
  // Recurring alarms feed the same timers: the Scheduler wakes for their next
  // occurrence and completes what they create. The occurrence math is this
  // host's engine; another host would plug in its own behind the same contract.
  const recurringAlarms = new RecurringAlarmService({
    store: openedStore,
    engine: new CronerScheduleEngine(),
    tasks,
    config: () => configStore.current().config,
    isHostReady,
  });
  tasks.addTimerSource(recurringAlarms);
  // Group memory is a background reader of stored messages: it only needs the
  // published configuration and the same readiness gate the scheduler uses, so
  // a disabled or reconnecting Telegram never starts a model call here.
  const sleeping = new SleepingService({
    store: openedStore,
    configStore,
    secrets,
    isHostReady,
  });
  // The room write path: an admitted input is held, a Release seals it into a
  // queued invocation through the same ledger Telegram uses.
  const playgroundStore = new PlaygroundStore(openedStore.orm);
  const playgroundIngress = new PlaygroundIngress(openedStore.orm, {
    assets: playgroundAssets,
    onQueued: () => state.scheduler?.wake(),
  });
  const bridge = createImageBridge({
    service: imageService,
    store: openedStore,
    tasks,
    eligible: imageEligible,
    prepareInputImage: (mediaId, signal) => media.prepareInputImage(mediaId, signal),
  });
  state.imageBridge = bridge;
  bridge.reconcile();
  const plugins = loadPlugins(BUILTIN_PLUGINS, {
    image: bridge,
  });
  const systemResources = await FileSystemResources.load(BUNDLED_SYSTEM_RESOURCES_DIR, plugins.skillDirectories);
  logEvent('system_skills_loaded', { skills: systemResources.skills.map((skill) => skill.name).join(',') });
  // Bundled documentation spaces: the user manual packed at build time. A
  // missing pack only disables the document capabilities; doctor reports it.
  const docSpaces = await FileSystemDocSpaces.load([bundledManualSpace(BUNDLED_MANUAL_DIR)]);
  logEvent('doc_spaces_loaded', {
    spaces: docSpaces.summaries.map((space) => `${space.id}:${space.documents}`).join(','),
  });
  if (docSpaces.missing.length > 0) {
    logEvent('doc_spaces_missing', { spaces: docSpaces.missing.join(',') });
  }
  // The host profile, the plugins' host lists and the image bridge's
  // per-conversation switch are decided in exactly one place.
  const tooling = createHostTooling({
    store: openedStore,
    configStore,
    plugins,
    media,
    secrets,
    memoPad,
    memoBlobs,
    stickers: () => telegramConnection.stickers,
    mcp: mcpManager,
    tasks,
    docSpaces,
    toolImageStore,
    imageBridge: bridge,
  });
  const skillVisibleForHost = tooling.skillVisible;
  // Runtime-internal capabilities: dispatched through the execute primitive.
  // The host profile decides which of them exist at all, so a Playground
  // room never inherits Telegram-only tools just because they are configured.
  const capabilityTools = tooling.capabilityTools;
  // Directly exposed non-primitive tools: allowlisted MCP tools only.
  const additionalTools = tooling.additionalTools;
  return {
    store,
    imageService,
    imageBridge: bridge,
    configStore,
    providerKeyDigests: registry.keyDigests ?? {},
    jarDigests,
    mcpServerKeyDigests: mcpDigests,
    modelSwitcher,
    telegram,
    telegramConnection,
    discord,
    discordConnection,
    connections,
    isHostReady,
    modelGate,
    playgroundAssets,
    toolImageStore,
    media,
    mediaClient,
    mcpManager,
    tasks,
    recurringAlarms,
    warnings,
    sleeping,
    playgroundStore,
    playgroundIngress,
    plugins,
    systemResources,
    skillVisibleForHost,
    capabilityTools,
    additionalTools,
    mcpSkills: tooling.mcpSkills,
  };
}
