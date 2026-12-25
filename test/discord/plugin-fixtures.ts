/**
 * The Discord main chain with the built-in plugins mounted the way the
 * composition root mounts them, so a faux model can reach `execute` and the
 * capabilities behind it on a Discord conversation: the alarm and dictionary
 * always, web search with the chain's secret store, and image generation when
 * the test supplies the image bridge (without one the plugin's service never
 * starts, so it contributes nothing).
 *
 * Only the wire, the model and the image bridge are fake; the plugin list, the
 * long-task service and the scheduler that fires the alarms are the real ones.
 */
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import type { CapabilityToolFactory } from '../../src/orchestration/agent-runtime/types.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import type { ImageToolBridge } from '../../src/plugins/image/bridge/index.ts';
import { loadPlugins } from '../../src/plugins/plugin.ts';
import { pluginsWithImages, startServices, toolService } from '../fixtures/image-plugin.ts';
import { openChain } from './chain-fixtures.ts';
import type { Chain } from './chain-types.ts';
import type { FixtureOptions } from './connection-fixtures.ts';

/** A model turn that calls one capability through `execute`. */
export const callCapability = (tool: string, input: Record<string, string | number | boolean | string[]>) =>
  fauxAssistantMessage(fauxToolCall('execute', { action: 'call', tool, input }), { stopReason: 'toolUse' });

/** A Discord chain whose invocations can reach the plugins mounted on Discord; `image` is the bridge the image plugin needs. */
export async function openPluginChain(options: FixtureOptions = {}, image?: ImageToolBridge): Promise<Chain> {
  const plugins = loadPlugins(image === undefined ? BUILTIN_PLUGINS : pluginsWithImages(toolService(image)));
  let chain: Chain | undefined;
  const capabilityTools: CapabilityToolFactory = (context, deadline, capabilities, live) => {
    if (chain === undefined) {
      throw new Error('the chain is not open yet');
    }
    const { configStore, core, secrets, store } = chain;
    return [
      ...plugins.capabilities(
        store,
        configStore.current().config,
        context,
        deadline,
        core.tasks,
        capabilities.resolveMedia,
        {
          readConfig: () => configStore.current().config,
          secrets,
          ...(live?.steer === undefined ? {} : { steer: live.steer }),
        },
      ),
    ];
  };
  chain = await openChain(options, { core: { capabilityTools, contextInjectors: plugins.contextInjectors } });
  if (image !== undefined) {
    await startServices(plugins, { store: chain.store, configStore: chain.configStore, tasks: chain.core.tasks });
  }
  return chain;
}
