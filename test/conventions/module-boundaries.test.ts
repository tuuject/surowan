/**
 * An optional module must stay removable by deleting its directory and its
 * registration (agent-doc/design/20261225 内部插件化架构.md). These rules freeze
 * the couplings that predate that goal and reject every new one.
 */
import { describe, expect, test } from 'vitest';
import {
  featureImports,
  pluginImports,
  pluginListImporters,
  pluginNamesInCore,
  pluginSchemaAccess,
  type SourceTree,
} from './module-boundaries.ts';
import { listFiles, readRepoFile } from './shared.ts';

/** Existing imports of a concrete plugin by the core, with the reason each stays. Do not add to this list. */
const PLUGIN_IMPORTS_ALLOWED: Readonly<Record<string, string>> = {
  'src/adapters/local-monolith/runtime/index.ts -> web-search': 'search providers validate the configuration',
  'src/adapters/local-monolith/runtime/serve-run.ts -> web-search': 'search availability aborts running invocations',
  'src/adapters/local-monolith/runtime/serve-run-admin.ts -> web-search': 'the panel lists the search providers',
  'src/ingress/admin/control.ts -> alarm': 'the alarm page cancels alarms',
  'src/ingress/admin/inspection.ts -> alarm': 'the alarm page lists alarms',
  'src/ingress/admin/routes/dictionary.ts -> dictionary': 'the dictionary page edits entries',
  'src/ingress/admin/oauth/cimd.ts -> web-fetch': 'client metadata is fetched through the pinned transport',
  'src/orchestration/replay/tools-spec.ts -> alarm': 'replay simulates the alarm tools',
  'src/orchestration/replay/tools-spec.ts -> image': 'replay simulates the image tools',
  'src/orchestration/replay/tools-capabilities.ts -> image': 'replay searches the image library',
};

const COMPOSITION_ROOTS = [
  'src/adapters/local-monolith/runtime/index.ts',
  'src/adapters/local-monolith/runtime/serve.ts',
  'src/doctor/index.ts',
];

/** Plugins whose data has always lived in core tables. A new plugin stores its own (`PluginHost.dataDir`). */
const SCHEMA_ALLOWED = [
  'src/plugins/alarm/admin.ts',
  'src/plugins/dictionary/admin.ts',
  'src/plugins/dictionary/index.ts',
  'src/plugins/dictionary/store.ts',
];

/** Plugins the core already refers to by id: receipts, replay, skill visibility, configuration sections. */
const NAMED_IN_CORE: ReadonlySet<string> = new Set(['alarm', 'dictionary', 'image', 'web-fetch', 'web-search']);

const unique = (values: readonly string[]): string[] => [...new Set(values)].sort();
const treeOf = (files: readonly string[]): SourceTree => new Map(files.map((file) => [file, readRepoFile(file)]));

describe('backend plugins', () => {
  const tree = treeOf(listFiles('src'));

  test('the core imports a concrete plugin only where it always did', () => {
    expect(unique(pluginImports(tree)), 'use the contract in src/plugins/service.ts').toEqual(
      Object.keys(PLUGIN_IMPORTS_ALLOWED).sort(),
    );
  });

  test('only the composition roots load the built-in list', () => {
    expect(unique(pluginListImporters(tree))).toEqual(COMPOSITION_ROOTS);
  });

  test('a plugin keeps its data out of the core tables', () => {
    expect(unique(pluginSchemaAccess(tree))).toEqual(SCHEMA_ALLOWED);
  });

  test('the core never branches on the id of a new plugin', () => {
    expect(pluginNamesInCore(tree, NAMED_IN_CORE)).toEqual([]);
  });
});

describe('Admin Panel features', () => {
  test('a feature module is imported only where it is registered', () => {
    const tree = treeOf(listFiles('apps/admin-next/src', (name) => /\.tsx?$/.test(name)));
    expect(featureImports(tree), 'src/features/<name> belongs to its routes, nav.ts and locales').toEqual([]);
  });
});

test('the rules catch a module that is wired into the core', () => {
  const tree: SourceTree = new Map([
    ['src/plugins/builtin.ts', "import work from './work/index.ts';"],
    ['src/plugins/plugin.ts', "import { x } from './work/session.ts';"],
    ['src/plugins/work/index.ts', "import { s } from './session.ts';\nexport default { id: 'work' };"],
    ['src/plugins/work/session.ts', "import { longTasks } from '../../store/schema/index.ts';"],
    ['src/plugins/other/index.ts', "import { s } from '../work/session.ts';"],
    ['src/orchestration/scheduler/loop.ts', "import { s } from '../../plugins/work/session.ts';"],
    ['src/context/builder/render.ts', "if (completion.pluginId === 'work') {}"],
    ['src/store/store.ts', "import { BUILTIN_PLUGINS } from '../plugins/builtin.ts';"],
    ['apps/admin-next/src/routes/work.tsx', "import { WorkPage } from '@/features/work/page.tsx';"],
    ['apps/admin-next/src/nav.ts', "import { icon } from './features/work/icon.ts';"],
    ['apps/admin-next/src/features/work/page.tsx', "import { api } from './api.ts';"],
    ['apps/admin-next/src/stores/ui.ts', "import { w } from '@/features/work/state.ts';"],
    ['apps/admin-next/src/features/other/page.tsx', "import { w } from '../work/state.ts';"],
  ]);
  expect(pluginImports(tree)).toEqual([
    'src/plugins/plugin.ts -> work',
    'src/plugins/other/index.ts -> work',
    'src/orchestration/scheduler/loop.ts -> work',
  ]);
  expect(pluginListImporters(tree)).toEqual(['src/store/store.ts']);
  expect(pluginSchemaAccess(tree)).toEqual(['src/plugins/work/session.ts']);
  expect(pluginNamesInCore(tree, new Set())).toEqual(['src/context/builder/render.ts names work']);
  expect(featureImports(tree)).toEqual([
    'apps/admin-next/src/stores/ui.ts -> work',
    'apps/admin-next/src/features/other/page.tsx -> work',
  ]);
});
