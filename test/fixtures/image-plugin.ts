/** Image generation as the plugin set runs it, on whatever service a test supplies. */
import type { RuntimeConfigurationStore } from '../../src/platform/runtime-config.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { imageCapabilities } from '../../src/plugins/image/background.ts';
import type { ImageToolBridge } from '../../src/plugins/image/bridge/index.ts';
import type { ToolImageAccess } from '../../src/plugins/image/bridge/shared.ts';
import { type AgentPlugin, type LoadedPlugins, loadPlugins } from '../../src/plugins/plugin.ts';
import type { PluginService } from '../../src/plugins/service.ts';
import type { PluginServiceEnvironment } from '../../src/plugins/services.ts';
import { LongTaskService } from '../../src/store/long-tasks/index.ts';

/** For a bridge whose test submits no tool image. */
export const noToolImages: ToolImageAccess = () => {
  throw new Error('unexpected tool image access');
};

const EMPTY_PAGE = { items: [], total: 0, limit: 4, offset: 0 };

/** A bridge that is switched on, offers empty libraries and refuses to submit; override what the test needs. */
export function fakeToolBridge(overrides: Partial<ImageToolBridge> = {}): ImageToolBridge {
  return {
    enabledFor: () => true,
    toolImages: noToolImages,
    submit: () => Promise.reject(new Error('unexpected image submission')),
    modelList: () => [],
    agentAssets: () => EMPTY_PAGE,
    agentAsset: () => null,
    agentPromptAssets: () => EMPTY_PAGE,
    isAgentPromptVisible: () => false,
    ...overrides,
  };
}

/** The tools and the switch of a fake bridge, as the plugin's service contributes them. */
export function toolService(bridge: ImageToolBridge): PluginService {
  return {
    enabledFor: bridge.enabledFor,
    capabilities: (scope) => imageCapabilities(scope, bridge),
    stop: () => undefined,
  };
}

/** The built-in plugins with `service` in place of the one the image plugin would start. */
export function pluginsWithImages(service: PluginService): readonly AgentPlugin[] {
  return BUILTIN_PLUGINS.map((plugin) => (plugin.id === 'image' ? { ...plugin, service: () => service } : plugin));
}

/** Starts the services the way `serve` does, with every host ready and no log. */
export async function startServices(
  plugins: LoadedPlugins,
  environment: {
    readonly store: PluginServiceEnvironment['store'];
    readonly configStore: RuntimeConfigurationStore;
    readonly tasks?: LongTaskService;
  },
): Promise<LoadedPlugins> {
  const { store, configStore, tasks = new LongTaskService(store.orm) } = environment;
  await plugins.services.start({
    store,
    configStore,
    tasks,
    secrets: new SecretStore(),
    isHostReady: () => true,
    log: () => undefined,
  });
  return plugins;
}

/** Loads the built-in plugins with image generation running on `service`. */
export async function startImagePlugins(
  service: PluginService,
  environment: Parameters<typeof startServices>[1],
): Promise<LoadedPlugins> {
  return await startServices(loadPlugins(pluginsWithImages(service)), environment);
}
