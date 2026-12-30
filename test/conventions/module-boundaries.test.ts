/**
 * An optional module must stay removable by deleting its directory and its
 * registration (agent-doc/design/20261225 内部插件化架构.md). These rules freeze
 * the couplings that predate that goal and reject every new one.
 */
import { describe, expect, test } from 'vitest';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import {
  featureImports,
  pluginIdBranches,
  pluginImports,
  pluginListImporters,
  pluginNamesInCore,
  pluginSchemaAccess,
  type SourceTree,
} from './module-boundaries.ts';
import { listFiles, readRepoFile } from './shared.ts';

const COMPOSITION_ROOTS = [
  'src/adapters/local-monolith/config/plugin-rules.ts',
  'src/adapters/local-monolith/runtime/serve.ts',
  'src/doctor/index.ts',
];

/** Plugins whose data has always lived in core tables. A new plugin stores its own (`PluginHost.dataDir`). */
const SCHEMA_ALLOWED = [
  'src/plugins/alarm/admin.ts',
  'src/plugins/dictionary/admin.ts',
  'src/plugins/dictionary/index.ts',
  'src/plugins/dictionary/store.ts',
  'src/plugins/image/conversations.ts',
  'src/plugins/image/service.ts',
];

/** Bundled plugins whose service works on what the core declares for them (`PluginHost.core`). */
const CORE_DATA_ALLOWED = ['image'];

/** Ids that are ordinary words too: a literal proves nothing, only branching on the id does. */
const EVERYDAY_WORDS: ReadonlySet<string> = new Set(['image']);

/**
 * Declarations stay in the core, and these sections are spelled like the plugin's
 * id: the configuration diff names the plugin's own section, and the manual page
 * table names every surface command the page documents, including the dictionary
 * plugin's routes. Neither branches on the id.
 */
const NAMED_BY_A_DECLARATION = [
  'src/ingress/admin/catalog/pages/data.ts names dictionary',
  'src/platform/config/diff-merge.ts names dictionary',
];

const unique = (values: readonly string[]): string[] => [...new Set(values)].sort();
const treeOf = (files: readonly string[]): SourceTree => new Map(files.map((file) => [file, readRepoFile(file)]));

describe('backend plugins', () => {
  const tree = treeOf(listFiles('src'));

  test('the core never imports a concrete plugin', () => {
    expect(unique(pluginImports(tree)), 'use the contracts directly under src/plugins/').toEqual([]);
  });

  test('only the composition roots load the built-in list', () => {
    expect(unique(pluginListImporters(tree))).toEqual(COMPOSITION_ROOTS);
  });

  test('a plugin keeps its data out of the core tables', () => {
    expect(unique(pluginSchemaAccess(tree))).toEqual(SCHEMA_ALLOWED);
  });

  test('the core never branches on the id of a new plugin', () => {
    expect(pluginNamesInCore(tree, EVERYDAY_WORDS)).toEqual(NAMED_BY_A_DECLARATION);
    expect(pluginIdBranches(tree)).toEqual([]);
  });

  test('no other plugin is handed the core data', () => {
    const granted = BUILTIN_PLUGINS.filter(({ coreData }) => coreData === true).map(({ id }) => id);
    expect(granted, 'a new plugin gets by with PluginHost').toEqual(CORE_DATA_ALLOWED);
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
    ['src/store/receipts.ts', "const mine = eq(longTasks.pluginId, 'everyday');"],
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
  expect(pluginIdBranches(tree)).toEqual(['src/context/builder/render.ts', 'src/store/receipts.ts']);
  expect(featureImports(tree)).toEqual([
    'apps/admin-next/src/stores/ui.ts -> work',
    'apps/admin-next/src/features/other/page.tsx -> work',
  ]);
});
