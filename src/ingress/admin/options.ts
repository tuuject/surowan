import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import type { MediaDownloader } from '../../capabilities/media/download.ts';
import type { MemoBlobStore } from '../../context/memo-pad/blobs.ts';
import type { ImageBridge } from '../../image/bridge/index.ts';
import type { ImageService } from '../../image/service.ts';
import type { BucketScheduler } from '../../orchestration/scheduler/index.ts';
import type { RawConfig } from '../../platform/config/index.ts';
import type { ConfigController } from '../../platform/config/write.ts';
import type { ImConnectionRegistry } from '../../platform/im-connection.ts';
import type { HostKind } from '../../platform/im-host/identity.ts';
import type { McpServerToolListing } from '../../capabilities/mcp/support.ts';
import type { AgentModelSwitcher } from '../../platform/models/switch.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import type { SecretStore } from '../../platform/secrets.ts';
import type { McpServerAvailability } from '../../platform/warning-catalog.ts';
import type { SearchProviderRule } from '../../platform/web-search.ts';
import type { LongTaskService } from '../../store/long-tasks/index.ts';
import type { RecurringAlarmService } from '../../store/recurring-alarms/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import type { WarningService } from '../../store/warnings.ts';
import type { PluginRequest } from '../../plugins/service.ts';
import type { CimdTransport } from './oauth/cimd.ts';
import type { PlaygroundAdminDeps } from './playground/index.ts';
import type { LiveStreamOptions } from './routes/live.ts';

/** What the Admin server is built from, and the replay inputs its routes accept. */

export type AdminConfig = NonNullable<RawConfig['admin']>;

/** Replay-only template and model overrides. Runtime protocol and other fixed prompt parts are never writable. */
export interface ReplayInvocationInput {
  readonly global_prompt?: string;
  readonly group_prompt?: string;
  readonly before_send_id?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly thinking_level?: ModelThinkingLevel;
}

/** The read-only replay selection a preflight accepts; absent model fields inherit the Chat settings. */
export type ReplayPreflightSelection = Pick<
  ReplayInvocationInput,
  'before_send_id' | 'provider' | 'model' | 'thinking_level'
>;

export interface AdminServerOptions {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  /** Live IM connection state; absent in standalone panels, which report disabled. */
  readonly connections?: ImConnectionRegistry;
  readonly scheduler?: BucketScheduler;
  readonly tasks?: LongTaskService;
  /** Admin-defined recurring alarms; absent in panels without a Scheduler, whose routes answer 503. */
  readonly recurringAlarms?: RecurringAlarmService;
  readonly modelSwitcher?: AgentModelSwitcher;
  readonly configReloader?: ConfigController;
  /** Memo Pad blob storage; absent uses the configured `data_dir`. */
  readonly memoBlobs?: MemoBlobStore;
  /** Registers panel-supplied plaintext secrets before they are written or sent. */
  readonly secrets?: SecretStore;
  /** Image generation service; absent when the host runs without one. */
  readonly imageService?: ImageService;
  /** The image bridge; absent without image generation. */
  readonly imageBridge?: ImageBridge;
  /** Playground rooms: store, write ingress and local picture store. */
  readonly playground?: PlaygroundAdminDeps;
  /** Starts the graceful shutdown that exits with the restart code. */
  readonly requestRestart?: () => void;
  /** Replays one audit invocation; absent when the agent runtime is not wired. */
  readonly replayInvocation?: (id: bigint, input: ReplayInvocationInput, signal: AbortSignal) => Promise<unknown>;
  /** Read-only replay checks and retained editable templates; neither calls a model. */
  readonly replayPreflight?: (id: bigint, selection?: ReplayPreflightSelection) => unknown;
  readonly invocationPrompts?: (id: bigint) => unknown;
  /**
   * Media bytes stay on the server; the caller can only name invocation-associated media IDs. One downloader
   * per host whose media rows are downloaded; the invocation media reader picks by the row's host.
   */
  readonly mediaDownloaders?: Readonly<Partial<Record<HostKind, MediaDownloader>>>;
  /** Answers `/api/plugins/<id>/…`; undefined means no running plugin serves the path. */
  readonly pluginRequest?: (pluginId: string, request: PluginRequest) => Promise<Response | undefined>;
  readonly shutdownSignal?: AbortSignal;
  /** Shared with the scheduler so invocations and login attempts feed the same warnings. */
  readonly warnings?: WarningService;
  /** Live per-alias MCP availability for the standing warnings; absent outside `serve`. */
  readonly mcpServerStates?: (() => readonly McpServerAvailability[]) | undefined;
  /** Advertised tools per MCP alias for the servers page; absent outside `serve`. */
  readonly mcpServerTools?: (() => readonly McpServerToolListing[]) | undefined;
  /** Search providers registered by the loaded plugins; absent uses the bundled set. */
  readonly searchProviders?: readonly SearchProviderRule[];
  /** Live stream timers and cap; tests shorten the intervals instead of waiting out seconds. */
  readonly liveStreams?: LiveStreamOptions;
  /** Override for the MCP skill directory; tests and packaged hosts may relocate it. */
  readonly mcpSkillRoot?: string;
  /** Override for the packed user-manual directory served by the MCP docs tools. */
  readonly mcpManualRoot?: string;
  /** Lookup and request used for CIMD client metadata; tests inject a stub. */
  readonly oauthCimdTransport?: CimdTransport;
}
