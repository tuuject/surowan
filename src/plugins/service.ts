import type { Api, AssistantMessageEventStream, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai';
import type Database from 'better-sqlite3';
import type { ExecutableCapability } from '../capabilities/execute-tool.ts';
import type { GeneratedPictureRef } from '../capabilities/send/picture-types.ts';
import type { RawConfig } from '../platform/config/index.ts';
import type { HostKind } from '../platform/im-host/identity.ts';
import type { AgentModelCatalogEntry } from '../platform/models/switch.ts';
import type { SecretStore } from '../platform/secrets.ts';
import type { PluginTaskScope, WaitingTask } from '../store/long-tasks/index.ts';
import type { Orm } from '../store/store.ts';
import type { PanelRoutes } from './panel.ts';
import type { InvocationScope } from './plugin.ts';
import type { SimulateTools } from './replay.ts';

/**
 * The contract of a plugin that lives longer than one invocation: it starts
 * with the process, works in the background and is stopped on shutdown.
 *
 * A service sees the process only through `PluginHost`. It gets no whole
 * configuration and no database: what it stores lives in its own directory, so
 * removing the plugin leaves nothing behind in the core tables or schema. The
 * one exception is a bundled plugin whose tables the core has always declared;
 * see `CoreData`.
 */

/** Settles tasks an invocation of this plugin created; it cannot create any. */
export type PluginTaskSettlement = Omit<PluginTaskScope, 'create' | 'atInvocationQuota'>;

export interface PluginTasks {
  /**
   * Every unsettled task of this plugin. Read it at startup: work the previous
   * process left behind has to be resumed or failed, or the Conversation waits
   * for a result that never comes.
   */
  waiting(): readonly WaitingTask[];
  /** The settling half of the task scope of one Conversation, taken from a task it created there. */
  inConversation(conversationId: bigint): PluginTaskSettlement;
}

/**
 * The operator's providers and models. A plugin names one by provider alias and
 * model id; credentials, addresses and headers stay with the registry.
 */
export interface PluginModels {
  /** The text-capable models of the published configuration. */
  list(): readonly AgentModelCatalogEntry[];
  /** One registered model without its address and headers; undefined when it is not configured. */
  get(provider: string, model: string): Model<Api> | undefined;
  /**
   * One audited, billed model call against the published registry; usable as
   * the stream function of a pi `Agent`. It never throws: a model that is no
   * longer configured or a failed setup is an error stream.
   */
  stream(model: Model<Api>, context: Context, options?: SimpleStreamOptions): AssistantMessageEventStream;
}

/**
 * What a plugin gets when its tables and its configuration section are declared
 * in the core. Only a plugin that sets `coreData` receives it, and only bundled
 * plugins that predate `PluginHost` do; a new plugin stores its own data.
 */
export interface CoreData {
  /** The process's SQLite connection. It is borrowed: the process closes it, after every service stopped. */
  readonly db: Database.Database;
  /** The host's typed view of the same connection. */
  readonly orm: Orm;
  /** The configuration published now. */
  readonly config: () => RawConfig;
  /** Whether a host can act right now; one that is stopped or connecting keeps its work in place. */
  readonly isHostReady: (host: HostKind) => boolean;
}

export interface PluginHost {
  /** `<data_dir>/plugins/<id>`, created for the plugin; nothing else reads or writes it. */
  readonly dataDir: string;
  /**
   * The plugin's own `plugins.<id>` section as published now, or undefined.
   * The core does not know its shape: the plugin validates what it reads.
   */
  readonly settings: () => object | undefined;
  readonly tasks: PluginTasks;
  readonly models: PluginModels;
  /** Resolves the SecretRefs of the plugin's own settings and scrubs known values from text. */
  readonly secrets: Pick<SecretStore, 'resolve' | 'redact' | 'redactError'>;
  /** Writes one structured log line carrying the plugin id. */
  readonly log: (event: string, fields?: Readonly<Record<string, string | number | boolean | null>>) => void;
  /** Present only for a plugin that sets `coreData`. */
  readonly core?: CoreData;
}

/**
 * What a service's tools get for one invocation: the parts of the scope that
 * are bound to the current Conversation, without the configuration or database.
 */
export type ServiceInvocationScope = Pick<
  InvocationScope,
  'context' | 'deadline' | 'audit' | 'tasks' | 'resolveMedia' | 'readImage' | 'storeToolImage' | 'steer'
>;

/** One request below `/api/plugins/<id>`, after the panel authenticated it. */
export interface PluginRequest {
  readonly request: Request;
  readonly url: URL;
  /** Path segments after the plugin id, as sent (still percent-encoded). */
  readonly path: readonly string[];
  /** The administrator's username. */
  readonly actor: string;
}

/** A candidate configuration one service accepted; none of it is in force before `publish`. */
export interface PreparedConfig {
  /**
   * Identity of everything the service would adopt, resolved credentials
   * included. It is compared instead of the content, so it must change with it.
   */
  readonly version: string;
  /** Adopts it. Synchronous: it runs in the step that publishes the configuration itself. */
  readonly publish: () => void;
}

export interface PluginService {
  /**
   * Whether one Conversation gets the plugin's tools and skills. Asked for every
   * invocation; absent means every Conversation does.
   */
  readonly enabledFor?: (conversationId: bigint) => boolean;
  /** Tools of this service, assembled per invocation like a plugin's own `capabilities`. */
  readonly capabilities?: (scope: ServiceInvocationScope) => readonly ExecutableCapability[];
  /** Answers replayed tools in place of the plugin's own `simulate`, for answers that need the live service. */
  readonly simulate?: SimulateTools;
  /** Answers the panel root the plugin claimed, in place of `PanelRoutes.create`. */
  readonly panel?: PanelRoutes['create'];
  /** Answers the plugin's own panel API; undefined means the path does not exist. */
  readonly handleRequest?: (request: PluginRequest) => Promise<Response | undefined>;
  /**
   * The pictures of one finished generation that this Conversation may send, by
   * the id the `send` tool names. Undefined when the id is unknown here or
   * belongs to another Conversation; empty when it finished without pictures.
   */
  readonly pictures?: (generationId: string, conversationId: bigint) => readonly GeneratedPictureRef[] | undefined;
  /**
   * Checks a candidate before any part of it is published. Throwing refuses the
   * whole candidate, and everything stays as it was. Only for a service that
   * holds state derived from the configuration, such as resolved credentials.
   */
  readonly prepareConfig?: (candidate: RawConfig) => Promise<PreparedConfig>;
  /**
   * Aborts running work and releases every resource. Unfinished tasks may stay
   * waiting; the next start finds them through `tasks.waiting()`.
   */
  readonly stop: () => Promise<void> | void;
}

/**
 * Builds and starts one service. It is awaited during startup, so slow work
 * belongs in the background; a failure disables this plugin, never the bot.
 */
export type StartPluginService = (host: PluginHost) => PluginService | Promise<PluginService>;
