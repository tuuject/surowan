import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { loadPlugins } from '../../src/plugins/plugin.ts';

/** The panel paths of the built-in plugins, for a server built without a runtime around it. */
export const builtinPluginPanel = loadPlugins(BUILTIN_PLUGINS).panel;
