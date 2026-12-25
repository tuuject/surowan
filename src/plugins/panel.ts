import { json } from '../admin-api/http.ts';
import type { CallerClass } from '../admin-api/secret-input.ts';
import type { ConfigController } from '../platform/config/write.ts';
import type { RuntimeConfigurationStore } from '../platform/runtime-config.ts';
import type { SecretStore } from '../platform/secrets.ts';
import type { LongTaskService } from '../store/long-tasks/index.ts';
import type { Orm } from '../store/store.ts';
import type { ReadExtensions } from './extension-points.ts';
import type { AgentPlugin } from './plugin.ts';
import type { PluginTasks } from './service.ts';
import { type PluginServices, pluginTasks } from './services.ts';

/**
 * How plugins answer their part of the panel API.
 *
 * A bundled plugin whose paths were published before it was self-contained
 * keeps them: it claims one root below `/api` and answers everything under it.
 * Who may call which path is not decided here. The access table in
 * `@surowan/admin-surface` is shared with the CLI and MCP, and the panel applies
 * it first. A new plugin needs none of this: its service answers
 * `/api/plugins/<id>`, which has no access row and so refuses every programmatic
 * credential.
 */

/** One authenticated and authorized panel request. */
export interface PanelRequest {
  readonly request: Request;
  readonly url: URL;
  /** Path segments below `/api`, root included, as sent (still percent-encoded). */
  readonly segments: readonly string[];
  /** The administrator's username, or the class of the programmatic credential. */
  readonly actor: string;
  readonly caller: CallerClass;
}

/** Undefined means the path is not one this handler knows. */
export type PanelHandler = (request: PanelRequest) => Promise<Response | undefined>;

/** What the panel server supplies once for all plugins. */
export interface PanelEnvironment {
  readonly orm: Orm;
  readonly configStore: RuntimeConfigurationStore;
  /** Absent in a panel without a reloadable configuration. */
  readonly configReloader: ConfigController | undefined;
  readonly secrets: SecretStore | undefined;
  readonly tasks: LongTaskService;
}

/** What one plugin's handler gets: the environment, with the tasks narrowed to its own. */
export interface PanelHost extends Omit<PanelEnvironment, 'tasks'> {
  readonly tasks: PluginTasks;
  /** Values contributed to one extension point this plugin declared. */
  readonly extensions: ReadExtensions;
}

export interface PanelRoutes {
  /** The first path segment below `/api`; a root has exactly one owner. */
  readonly root: string;
  /**
   * Built once per panel. It answers even while the plugin contributes nothing
   * to invocations, because its settings page is where it is turned on. A
   * plugin whose service was running when the panel was built can answer from
   * there instead (`PluginService.panel`).
   */
  readonly create: (host: PanelHost) => PanelHandler;
}

export type PluginPanel = (environment: PanelEnvironment) => PanelHandler;

const ROOT_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
/** `/api/plugins/<id>/…` belongs to the plugin services. */
const SERVICE_ROOT = 'plugins';

/** Validates the claimed roots and joins every plugin's paths into one handler. */
export function createPluginPanel(
  plugins: readonly AgentPlugin[],
  services: Pick<PluginServices, 'handleRequest' | 'panel'>,
  extensions: ReadExtensions,
): PluginPanel {
  const owners = new Map<string, string>();
  for (const { id, panel } of plugins) {
    if (panel === undefined) {
      continue;
    }
    if (!ROOT_PATTERN.test(panel.root) || panel.root === SERVICE_ROOT) {
      throw new Error(`Plugin ${id} claims an invalid panel root: ${panel.root}`);
    }
    const owner = owners.get(panel.root);
    if (owner !== undefined) {
      throw new Error(`Duplicate panel root ${panel.root}: claimed by ${owner} and ${id}`);
    }
    owners.set(panel.root, id);
  }
  return (environment) => {
    const handlers = new Map(
      plugins.flatMap(({ id, panel }) => {
        if (panel === undefined) {
          return [];
        }
        const create = services.panel(id) ?? panel.create;
        return [[panel.root, create({ ...environment, tasks: pluginTasks(environment.tasks, id), extensions })]];
      }),
    );
    return async (call) => {
      const [root = '', pluginId, ...path] = call.segments;
      if (root !== SERVICE_ROOT) {
        return await handlers.get(root)?.(call);
      }
      if (pluginId === undefined) {
        return undefined;
      }
      const { request, url, actor } = call;
      return (
        (await services.handleRequest(pluginId, { request, url, path, actor })) ??
        json({ error: 'not_found', message: 'Unknown plugin route' }, 404)
      );
    };
  };
}
