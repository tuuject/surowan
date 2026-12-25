import { basename } from 'node:path';
import type { AgentAssetSummary, AgentPromptSummary, Page, PublicModel } from '@surowan/image-service';
import type { ExecutableCapability } from '../capabilities/execute-tool.ts';
import type { ContextInjector } from '../context/injector.ts';
import type { FileConfig, RawConfig } from '../platform/config/index.ts';
import { HOST_KINDS, type HostKind } from '../platform/im-host/identity.ts';
import type { GenerationInputImage } from '../platform/image-input.ts';
import type { InvocationContext } from '../platform/invocation-context.ts';
import type { SecretStore } from '../platform/secrets.ts';
import type { ToolImageReference } from '../platform/tool-images.ts';
import { LongTaskService, type PluginTaskScope } from '../store/long-tasks/index.ts';
import { RECURRING_ALARM_PLUGIN_ID } from '../store/recurring-alarms/payload.ts';
import type { BusinessStore, Orm } from '../store/store.ts';
import { createToolAudit, type ToolAudit } from '../store/tool-audit.ts';
import {
  collectExtensionPoints,
  collectExtensions,
  type ExtensionContributionLike,
  type ExtensionPoint,
  type ExtensionPointLike,
  type ReadExtensions,
} from './extension-points.ts';
import { createPluginPanel, type PanelRoutes, type PluginPanel } from './panel.ts';
import { collectSimulations, type ImageLibraries, type SimulatedTool, type SimulateTools } from './replay.ts';
import type { StartPluginService } from './service.ts';
import { PluginServices } from './services.ts';

export {
  contribute,
  defineExtensionPoint,
  type ExtensionContribution,
  type ExtensionContributionLike,
  type ExtensionPoint,
  type ExtensionPointLike,
} from './extension-points.ts';

const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
/**
 * Task owner ids the runtime itself writes. The context builder trusts a
 * recurring alarm's task because only the runtime can own that id; a plugin
 * taking it would get its own task data rendered as an operator instruction.
 */
const RESERVED_PLUGIN_IDS: ReadonlySet<string> = new Set([RECURRING_ALARM_PLUGIN_ID]);

/**
 * The image-generation bridge a plugin sees. `undefined` when the host has no
 * image service wired (the plugin then contributes nothing).
 */
export interface ImagePluginBridge {
  /** The global image configuration is usable. */
  enabled(): boolean;
  /**
   * The conversation may submit new generations. A Telegram chat follows the
   * global switch; a Playground room is opt-in per room, so the same process
   * can serve both. Turning the switch off only blocks new submissions.
   */
  enabledFor(conversationId: bigint): boolean;
  submit(
    params: {
      conversationId: bigint;
      invocationId: bigint | null;
      toolCallId: string;
      authoredPrompt: string;
      modelId: string | undefined;
      aspectRatio: string | undefined;
      resolution: string | undefined;
      outputSize: string | undefined;
      outputCount: number | undefined;
      inputImages: readonly GenerationInputImage[];
      /** Library asset ids from `search_image_assets`; re-checked on every use. */
      libraryAssetIds: readonly string[];
      extendedData: Record<string, unknown> | undefined;
    },
    signal?: AbortSignal,
  ): Promise<{
    generationId: string;
    replayed: boolean;
    modelId: string;
    outputCount: number;
  }>;
  modelList(): readonly PublicModel[];
  /**
   * The agent-facing asset library: only assets an administrator promoted
   * (`agent_visible`) and did not archive, projected to text metadata. The
   * library is global, so every use re-checks promotion through `agentAsset`.
   */
  agentAssets(query: { q: string; limit: number; offset: number }): Page<AgentAssetSummary>;
  /** One agent-usable asset, or null when private, archived or unknown. */
  agentAsset(id: string): AgentAssetSummary | null;
  agentPromptAssets(query: { q: string; limit: number; offset: number }): Page<AgentPromptSummary>;
  isAgentPromptVisible(id: string): boolean;
}

/**
 * What the host hands a plugin when it assembles tools for one invocation.
 * `context` is the live invocation state, refreshed by hot injection, so tools
 * read it at call time instead of copying it.
 */
export interface InvocationScope {
  readonly config: RawConfig;
  /**
   * The configuration currently published by the process. A long-running
   * invocation keeps the `config` it was assembled with, but a capability that
   * must follow hot changes (and freeze them per request) reads here instead.
   */
  readonly readConfig: () => RawConfig;
  readonly context: InvocationContext;
  readonly deadline: number;
  readonly audit: ToolAudit;
  /** The host's database, for plugins that contribute their own queries. */
  readonly orm: Orm;
  /** Per-plugin task scope bound to the current conversation. */
  readonly tasks: PluginTaskScope;
  /**
   * Resolves a conversation-authorized media reference (img_…) to its media id.
   * Absent when the host did not wire reference resolution.
   */
  readonly resolveMedia?: (ref: string) => bigint | undefined;
  /**
   * Reads one picture the current Conversation may see, by the reference the
   * model was shown (`img_…` or `toolimg_…`). Undefined for a
   * reference this Conversation is not authorized for; absent in previews.
   */
  readonly readImage?: (
    ref: string,
    signal: AbortSignal,
  ) => Promise<{ readonly base64: string; readonly mime: string } | undefined>;
  /** Image-generation bridge; `undefined` = the host runs without one. */
  readonly image?: ImagePluginBridge;
  /**
   * Normalizes and stores one picture as a tool image of this invocation's
   * Chat, the only Chat it can write to. Put the returned reference in the
   * result's `details.toolImages` with its marker in the content. Absent when
   * the process has no local asset store.
   */
  readonly storeToolImage?: (bytes: Uint8Array, signal: AbortSignal) => Promise<ToolImageReference>;
  /** Resolves SecretRefs for capabilities that need a credential at call time. */
  readonly secrets?: SecretStore;
  /**
   * Nudges the running model with an out-of-band message. Absent outside a live
   * run (registry validation, previews); a capability that only needs to report
   * something in its result never has to use it.
   */
  readonly steer?: (text: string) => void;
  /** Values contributed to one extension point this plugin declared. */
  readonly extensions: ReadExtensions;
}

/**
 * A built-in agent plugin. It only declares contributions; the host decides
 * when to assemble them. A plugin that has to outlive an invocation adds a
 * `service`; everything else stays declarative.
 */
export interface AgentPlugin {
  readonly id: string;
  /**
   * Hosts this plugin may run on. Required: a plugin declares its matrix
   * explicitly instead of silently landing wherever an omitted list would put it.
   */
  readonly hosts: readonly HostKind[];
  /**
   * Plugin ids that must load before this one. A plugin may only contribute to
   * extension points published by a plugin named here.
   */
  readonly dependencies?: readonly string[];
  /** Extension points this plugin publishes for its dependents. */
  readonly extensionPoints?: readonly ExtensionPointLike[];
  /** Values this plugin contributes to its dependencies' extension points. */
  readonly extensions?: readonly ExtensionContributionLike[];
  /**
   * Whether the plugin contributes anything right now. Returning false hides
   * its capabilities and its skills; a plugin that is conditionally available
   * must not list the condition anywhere else.
   */
  readonly available?: (config: RawConfig, extensions: ReadExtensions) => boolean;
  /**
   * Rules of the plugin's own configuration that the schema cannot express;
   * throws with a message for the operator. A file that breaks them is refused
   * as a whole, wherever it is loaded or written.
   */
  readonly validateConfig?: (config: FileConfig, extensions: ReadExtensions) => void;
  /** Absolute skill directories; each basename is the skill name and holds SKILL.md. */
  readonly skills?: readonly string[];
  /** Runtime-internal capabilities, dispatched and audited through `execute`. */
  readonly capabilities?: (scope: InvocationScope) => readonly ExecutableCapability[];
  /**
   * Answers the plugin's tools while a past scene is replayed; see `replay.ts`.
   * A tool left out is refused there.
   */
  readonly simulate?: SimulateTools;
  /** Per-batch context injectors, run in plugin load order. */
  readonly contextInjectors?: readonly ContextInjector[];
  /** The plugin's own paths of the panel API; see `panel.ts`. */
  readonly panel?: PanelRoutes;
  /**
   * Starts the plugin's background half; see `service.ts`. While it is not
   * running, the plugin contributes no capabilities and no skills.
   */
  readonly service?: StartPluginService;
}

/** Type helper for plugin modules. It validates nothing: `loadPlugins` does. */
export function definePlugin<const T extends AgentPlugin>(plugin: T): T {
  return plugin;
}

export interface LoadPluginsOptions {
  /** Image-generation bridge handed to plugins that opt in (`scope.image`). */
  readonly image?: ImagePluginBridge;
  /** What a replay may read of the image libraries; live tools never get it. */
  readonly imageLibraries?: ImageLibraries;
  /** Conversation media-reference resolver handed to plugins (`scope.resolveMedia`). */
  readonly resolveMedia?: (ref: string) => bigint | undefined;
}

export interface LoadedPlugins {
  /** Mounted under system:///skills/ next to the bundled tree, see `FileSystemResources.load`. */
  readonly skillDirectories: readonly string[];
  /** Skill name to the hosts that mount it. Unlisted skills are host-neutral. */
  readonly skillHosts: ReadonlyMap<string, readonly HostKind[]>;
  /** Whether one skill's owning plugin is available under `config`. */
  readonly skillAvailable: (skillName: string, config: RawConfig) => boolean;
  /** Runs every plugin's `validateConfig`; the first broken rule throws. */
  readonly validateConfig: (config: FileConfig) => void;
  /** Plugins that contribute under `previous` and no longer do under `next`. */
  readonly withdrawn: (previous: RawConfig, next: RawConfig) => readonly Pick<AgentPlugin, 'id' | 'hosts'>[];
  /** Values contributed to one extension point, in plugin load order. */
  readonly extensions: ReadExtensions;
  /** All plugins' context injectors, in plugin load order. */
  readonly contextInjectors: readonly ContextInjector[];
  /** The plugins' background halves; the composition root starts and stops them. */
  readonly services: PluginServices;
  /** Answers every panel request below a root some plugin owns. */
  readonly panel: PluginPanel;
  /** Fresh simulations for one replay whose scene may call `tools`, by tool name. */
  readonly simulate: (config: RawConfig, tools: ReadonlySet<string>) => ReadonlyMap<string, SimulatedTool>;
  capabilities(
    store: BusinessStore,
    config: RawConfig,
    context: InvocationContext,
    deadline: number,
    tasks?: LongTaskService,
    resolveMedia?: (ref: string) => bigint | undefined,
    live?: {
      readonly readConfig?: () => RawConfig;
      readonly secrets?: SecretStore;
      readonly steer?: (text: string) => void;
      readonly readImage?: NonNullable<InvocationScope['readImage']>;
      readonly storeToolImage?: (chatId: bigint, bytes: Uint8Array, signal: AbortSignal) => Promise<ToolImageReference>;
    },
  ): readonly ExecutableCapability[];
}

/**
 * Validates plugin definitions and merges their contributions. Skill name
 * conflicts surface when the skill directories are loaded, capability name
 * conflicts when the execute registry is built, injector name conflicts here.
 */
export function loadPlugins(plugins: readonly AgentPlugin[], options: LoadPluginsOptions = {}): LoadedPlugins {
  const ids = new Set<string>();
  for (const plugin of plugins) {
    if (!PLUGIN_ID_PATTERN.test(plugin.id)) {
      throw new Error(`Plugin id is invalid: ${plugin.id}`);
    }
    if (ids.has(plugin.id)) {
      throw new Error(`Duplicate plugin id: ${plugin.id}`);
    }
    if (RESERVED_PLUGIN_IDS.has(plugin.id)) {
      throw new Error(`Plugin id is reserved by the runtime: ${plugin.id}`);
    }
    pluginHosts(plugin);
    ids.add(plugin.id);
  }
  const indexById = new Map<string, number>(plugins.map((plugin, index) => [plugin.id, index]));
  for (const [index, plugin] of plugins.entries()) {
    for (const dependency of plugin.dependencies ?? []) {
      if (dependency === plugin.id) {
        throw new Error(`Plugin ${plugin.id} cannot depend on itself`);
      }
      const dependencyIndex = indexById.get(dependency);
      if (dependencyIndex === undefined) {
        throw new Error(`Plugin ${plugin.id} depends on unknown plugin ${dependency}`);
      }
      if (dependencyIndex >= index) {
        throw new Error(`Plugin ${plugin.id} must load after its dependency ${dependency}`);
      }
    }
  }
  const points = collectExtensionPoints(plugins);
  const extensions = collectExtensions(plugins, points);
  const readExtensions: ReadExtensions = <T>(point: ExtensionPoint<T>): readonly T[] => {
    const values = extensions.get(point.name);
    if (values === undefined) {
      throw new Error(`Unknown extension point: ${point.name}`);
    }
    return values as readonly T[];
  };
  const services = new PluginServices(plugins);
  const contributes = (plugin: AgentPlugin, config: RawConfig): boolean =>
    services.ready(plugin) && plugin.available?.(config, readExtensions) !== false;
  const injectorNames = new Set<string>();
  // An injector runs only where its plugin runs: it inherits the plugin's
  // hosts, narrowed further by its own list. Without this an injector of a
  // Telegram-only plugin would still render for a room and read its internal
  // chat id as a Telegram one.
  const contextInjectors: readonly ContextInjector[] = plugins.flatMap((plugin) => {
    const hosts = pluginHosts(plugin);
    return (plugin.contextInjectors ?? []).map((injector) => withHosts(injector, hosts));
  });
  for (const injector of contextInjectors) {
    if (!PLUGIN_ID_PATTERN.test(injector.name)) {
      throw new Error(`Context injector name is invalid: ${injector.name}`);
    }
    if (injectorNames.has(injector.name)) {
      throw new Error(`Duplicate context injector name: ${injector.name}`);
    }
    injectorNames.add(injector.name);
  }
  return {
    skillDirectories: plugins.flatMap((plugin) => plugin.skills ?? []),
    skillHosts: new Map(
      plugins.flatMap((plugin) =>
        (plugin.skills ?? []).map((directory) => [basename(directory), pluginHosts(plugin)] as const),
      ),
    ),
    skillAvailable: (skillName, config) => {
      const owner = plugins.find((plugin) =>
        (plugin.skills ?? []).some((directory) => basename(directory) === skillName),
      );
      return owner === undefined || contributes(owner, config);
    },
    validateConfig: (config) => {
      for (const plugin of plugins) {
        plugin.validateConfig?.(config, readExtensions);
      }
    },
    withdrawn: (previous, next) =>
      plugins.filter((plugin) => contributes(plugin, previous) && !contributes(plugin, next)),
    extensions: readExtensions,
    contextInjectors,
    services,
    panel: createPluginPanel(plugins, services, readExtensions),
    simulate: (config, tools) =>
      collectSimulations(plugins, {
        config,
        tools,
        ...(options.imageLibraries === undefined ? {} : { imageLibraries: options.imageLibraries }),
      }),
    capabilities: (store, config, context, deadline, suppliedTasks, resolveMedia, live) => {
      const audit = createToolAudit(store, context.invocationId);
      const service = suppliedTasks ?? new LongTaskService(store.orm);
      const readConfig = live?.readConfig ?? (() => config);
      const storeImage = live?.storeToolImage;
      const storeToolImage =
        storeImage === undefined
          ? undefined
          : (bytes: Uint8Array, signal: AbortSignal) => storeImage(context.internalChatId, bytes, signal);
      return plugins.flatMap((plugin) => {
        const hosts = pluginHosts(plugin);
        if (!hosts.includes(context.hostKind)) {
          return [];
        }
        if (!contributes(plugin, config)) {
          return [];
        }
        const scope: InvocationScope = {
          config,
          readConfig,
          context,
          deadline,
          audit,
          orm: store.orm,
          tasks: context.invocationId === 0n ? unavailableTasks() : service.invocationScope(plugin.id, context, hosts),
          extensions: readExtensions,
          ...(resolveMedia === undefined ? {} : { resolveMedia }),
          ...(options.image === undefined ? {} : { image: options.image }),
          ...(storeToolImage === undefined ? {} : { storeToolImage }),
          ...(live?.secrets === undefined ? {} : { secrets: live.secrets }),
          ...(live?.steer === undefined ? {} : { steer: live.steer }),
          ...(live?.readImage === undefined ? {} : { readImage: live.readImage }),
        };
        return [...(plugin.capabilities?.(scope) ?? []), ...services.capabilities(plugin.id, scope)];
      });
    },
  };
}

function withHosts(injector: ContextInjector, pluginHosts: readonly HostKind[]): ContextInjector {
  const hosts = pluginHosts.filter((host) => injector.hosts === undefined || injector.hosts.includes(host));
  return {
    name: injector.name,
    hosts,
    collect: (text) => injector.collect(text),
    render: (input) => injector.render(input),
  };
}

/** The hosts a plugin was declared for. */
export function pluginHosts(plugin: AgentPlugin): readonly HostKind[] {
  if (plugin.hosts.length === 0) {
    throw new Error(`Plugin ${plugin.id} declares no hosts; an empty list would unmount it silently`);
  }
  for (const host of plugin.hosts) {
    if (!HOST_KINDS.includes(host)) {
      throw new Error(`Plugin ${plugin.id} declares an unknown host: ${String(host)}`);
    }
  }
  return plugin.hosts;
}

function unavailableTasks(): PluginTaskScope {
  const unavailable = (): never => {
    throw new Error('LongTaskService is not available outside a live invocation');
  };
  return {
    create: unavailable,
    get: unavailable,
    list: unavailable,
    report: unavailable,
    complete: unavailable,
    fail: unavailable,
    cancel: unavailable,
  };
}
