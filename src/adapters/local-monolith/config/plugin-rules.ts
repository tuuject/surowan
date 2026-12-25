import type { FileConfig } from '../../../platform/config/index.ts';
import { BUILTIN_PLUGINS } from '../../../plugins/builtin.ts';
import { loadPlugins } from '../../../plugins/plugin.ts';

const definitions = loadPlugins(BUILTIN_PLUGINS);

/**
 * Checks a configuration against the rules of every built-in plugin. It belongs
 * to loading the file rather than to the running process, so `check-config`,
 * `configure` and a panel write all refuse what `serve` would refuse.
 */
export function validatePluginConfig(config: FileConfig): void {
  definitions.validateConfig(config);
}
