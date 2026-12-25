import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExecutableCapability } from '../capabilities/execute-tool.ts';
import type { GeneratedPictureRef } from '../capabilities/send/picture-types.ts';
import type { RawConfig } from '../platform/config/index.ts';
import type { RuntimeConfigurationStore } from '../platform/runtime-config.ts';
import type { SecretStore } from '../platform/secrets.ts';
import type { LongTaskService } from '../store/long-tasks/index.ts';
import { createPluginModels } from './models.ts';
import type { PanelRoutes } from './panel.ts';
import type { AgentPlugin, InvocationScope } from './plugin.ts';
import type { SimulateTools } from './replay.ts';
import type {
  CoreData,
  PluginHost,
  PluginModels,
  PluginRequest,
  PluginService,
  PluginTasks,
  PreparedConfig,
} from './service.ts';

export interface PluginServiceEnvironment {
  readonly store: Pick<CoreData, 'db' | 'orm'>;
  readonly isHostReady: CoreData['isHostReady'];
  readonly configStore: RuntimeConfigurationStore;
  readonly secrets: SecretStore;
  readonly tasks: LongTaskService;
  readonly log: (event: string, fields: Readonly<Record<string, string | number | boolean | null>>) => void;
}

/**
 * The running services of the loaded plugins. Until `start` has run, a plugin
 * with a service contributes nothing: definition-only loads (configuration
 * validation, doctor) never start background work.
 */
export class PluginServices {
  readonly #plugins: readonly AgentPlugin[];
  readonly #running = new Map<string, PluginService>();
  #log: PluginServiceEnvironment['log'] = () => undefined;
  #describe: (error: unknown) => string = String;

  constructor(plugins: readonly AgentPlugin[]) {
    this.#plugins = plugins.filter((plugin) => plugin.service !== undefined);
  }

  /**
   * Starts every service in plugin load order. One that fails is logged and
   * left out, together with its tools, skills and routes; the bot runs on.
   */
  async start(environment: PluginServiceEnvironment): Promise<void> {
    const { log, secrets } = environment;
    this.#log = log;
    this.#describe = (error) => secrets.redactError(error);
    if (this.#plugins.length === 0) {
      return;
    }
    const { configStore, store } = environment;
    const models = createPluginModels({ configStore, secrets, orm: store.orm });
    for (const plugin of this.#plugins) {
      try {
        const service = await plugin.service?.(await createPluginHost(plugin, environment, models));
        if (service !== undefined) {
          this.#running.set(plugin.id, service);
          log('plugin_service_started', { plugin_id: plugin.id });
        }
      } catch (error) {
        log('plugin_service_failed', { plugin_id: plugin.id, phase: 'start', error: this.#describe(error) });
      }
    }
  }

  /** Whether the plugin can contribute: it has no service, or its service is running. */
  ready(plugin: AgentPlugin): boolean {
    return plugin.service === undefined || this.#running.has(plugin.id);
  }

  capabilities(pluginId: string, scope: InvocationScope): readonly ExecutableCapability[] {
    const build = this.#running.get(pluginId)?.capabilities;
    if (build === undefined) {
      return [];
    }
    const { context, deadline, audit, tasks, resolveMedia, readImage, storeToolImage, steer } = scope;
    return build({
      context,
      deadline,
      audit,
      tasks,
      ...(resolveMedia === undefined ? {} : { resolveMedia }),
      ...(readImage === undefined ? {} : { readImage }),
      ...(storeToolImage === undefined ? {} : { storeToolImage }),
      ...(steer === undefined ? {} : { steer }),
    });
  }

  /** Whether one Conversation gets the plugin; a plugin without a running service is not limited here. */
  enabledFor(pluginId: string, conversationId: bigint): boolean {
    return this.#running.get(pluginId)?.enabledFor?.(conversationId) !== false;
  }

  /** The running service's replay answers, when it has its own. */
  simulate(pluginId: string): SimulateTools | undefined {
    return this.#running.get(pluginId)?.simulate;
  }

  /** The running service's handler for the root its plugin claimed, when it has its own. */
  panel(pluginId: string): PanelRoutes['create'] | undefined {
    return this.#running.get(pluginId)?.panel;
  }

  /** The pictures of one generation, from the service that made it. */
  pictures(generationId: string, conversationId: bigint): readonly GeneratedPictureRef[] | undefined {
    for (const service of this.#running.values()) {
      const pictures = service.pictures?.(generationId, conversationId);
      if (pictures !== undefined) {
        return pictures;
      }
    }
    return undefined;
  }

  /** Lets every running service check one candidate; the first that throws refuses it for all. */
  async prepareConfig(candidate: RawConfig): Promise<PreparedConfig> {
    const prepared: (readonly [pluginId: string, config: PreparedConfig])[] = [];
    for (const [pluginId, service] of this.#running) {
      const config = await service.prepareConfig?.(candidate);
      if (config !== undefined) {
        prepared.push([pluginId, config]);
      }
    }
    return {
      version: JSON.stringify(prepared.map(([pluginId, config]) => [pluginId, config.version])),
      publish: () => {
        for (const [, config] of prepared) {
          config.publish();
        }
      },
    };
  }

  /** Undefined when no running service of that id answers the path. */
  async handleRequest(pluginId: string, request: PluginRequest): Promise<Response | undefined> {
    return await this.#running.get(pluginId)?.handleRequest?.(request);
  }

  /**
   * Stops every service together and waits at most `timeoutMs`. A service that
   * fails or hangs is logged; it never keeps the rest of the shutdown waiting.
   */
  async stop(timeoutMs: number): Promise<void> {
    const stopping = [...this.#running];
    this.#running.clear();
    const timeout = Promise.withResolvers<'timeout'>();
    const timer = setTimeout(() => timeout.resolve('timeout'), timeoutMs);
    await Promise.all(
      stopping.map(async ([pluginId, service]) => {
        try {
          const outcome = await Promise.race([(async () => await service.stop())(), timeout.promise]);
          if (outcome === 'timeout') {
            throw new Error(`Plugin service did not stop within ${timeoutMs} ms`);
          }
        } catch (error) {
          this.#log('plugin_service_failed', { plugin_id: pluginId, phase: 'stop', error: this.#describe(error) });
        }
      }),
    );
    clearTimeout(timer);
  }
}

async function createPluginHost(
  { id: pluginId, coreData }: AgentPlugin,
  environment: PluginServiceEnvironment,
  models: PluginModels,
): Promise<PluginHost> {
  const { store, configStore, secrets, tasks, isHostReady, log } = environment;
  const dataDir = join(configStore.current().config.data_dir, 'plugins', pluginId);
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  return {
    dataDir,
    settings: () => configStore.current().config.plugins?.[pluginId],
    tasks: pluginTasks(tasks, pluginId),
    models,
    secrets: {
      resolve: (reference) => secrets.resolve(reference),
      redact: (text) => secrets.redact(text),
      redactError: (error) => secrets.redactError(error),
    },
    log: (event, fields = {}) => log(event, { ...fields, plugin_id: pluginId }),
    ...(coreData === true
      ? { core: { db: store.db, orm: store.orm, config: () => configStore.current().config, isHostReady } }
      : {}),
  };
}

/**
 * One plugin's tasks outside an invocation. They can be settled but not created:
 * an event only reaches a Conversation in which the agent delegated a task to
 * this plugin.
 */
export function pluginTasks(tasks: LongTaskService, pluginId: string): PluginTasks {
  return {
    waiting: () => tasks.waiting(pluginId),
    inConversation: (conversationId) => {
      const { get, list, report, complete, fail, cancel } = tasks.scoped(pluginId, conversationId);
      return { get, list, report, complete, fail, cancel };
    },
  };
}
