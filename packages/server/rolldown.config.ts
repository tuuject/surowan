import { join, resolve } from 'node:path';
import { defineConfig } from 'rolldown';

const repositoryRoot = resolve(import.meta.dirname, '../..');

// Standalone child-process/worker entries are not reachable from cli.ts's import
// graph. Declare them here so preserveModules emits each beside its importer with
// the same repository-relative path and a .js extension.
const standaloneEntries: readonly string[] = ['src/capabilities/media/lottie-render.ts'];

export default defineConfig({
  input: ['src/cli.ts', ...standaloneEntries].map((entry) => join(repositoryRoot, entry)),
  platform: 'node',
  transform: { target: 'node24' },
  external: (id) => {
    if (id.startsWith('.') || id.startsWith('/')) {
      return false;
    }
    // Private workspace packages are bundled. Every registry dependency,
    // including native modules, remains a normal published dependency.
    return !id.startsWith('@surowan/');
  },
  output: {
    dir: 'dist',
    format: 'esm',
    preserveModules: true,
    preserveModulesRoot: repositoryRoot,
    cleanDir: true,
  },
});
