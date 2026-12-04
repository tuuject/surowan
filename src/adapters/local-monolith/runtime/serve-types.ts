/**
 * The contracts between the startup phases of `serve`: what the environment
 * phase hands the services phase, what the services phase hands the run phases,
 * and the hosts the run phases add. The phases themselves live in `serve.ts`
 * and `serve-run.ts`.
 */
import type { McpManager } from '../../../capabilities/mcp/index.ts';
import type { MediaDownloader } from '../../../capabilities/media/download.ts';
import type { MediaService } from '../../../capabilities/media/index.ts';
import type { PlaygroundAssetStore } from '../../../capabilities/media/local-assets.ts';
import type { SleepingService } from '../../../context/group-memory/sleeping.ts';
import type { ImageBridge } from '../../../image/bridge/index.ts';
import type { ImageService } from '../../../image/service.ts';
import type { PlaygroundIngress } from '../../../ingress/playground.ts';
import type { ToolImageStore } from '../../../orchestration/agent-runtime/types.ts';
import type { HostReadiness } from '../../../orchestration/host-scope.ts';
import type { KeyedSemaphore } from '../../../platform/concurrency.ts';
import type { ImConnectionRegistry } from '../../../platform/im-connection.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import type { ImHost } from '../../../platform/im-host/index.ts';
import type { AgentModelSwitcher } from '../../../platform/models/switch.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import type { LoadedPlugins } from '../../../plugins/plugin.ts';
import type { LongTaskService } from '../../../store/long-tasks/index.ts';
import type { PlaygroundStore } from '../../../store/playground/index.ts';
import type { RecurringAlarmService } from '../../../store/recurring-alarms/index.ts';
import type { WarningService } from '../../../store/warnings.ts';
import type { SqliteStore } from '../database.ts';
import type { DiscordConnectionManager } from '../discord/index.ts';
import type { DiscordInstanceHolder } from '../discord/instance.ts';
import type { HostTooling } from '../host-tooling.ts';
import type { FileSystemResources } from '../system-resources.ts';
import type { TelegramHost } from '../telegram/host.ts';
import type { TelegramConnectionManager } from '../telegram/index.ts';
import type { TelegramInstanceHolder } from '../telegram/instance.ts';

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
  /** The Telegram downloader: member avatars are read through it. */
  readonly mediaClient: MediaDownloader;
  /** One downloader per host whose media rows are downloaded; the Admin media reader dispatches by the row's host. */
  readonly downloaders: Readonly<Partial<Record<HostKind, MediaDownloader>>>;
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
