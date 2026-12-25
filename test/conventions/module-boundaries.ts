/**
 * What keeps an optional module deletable, as pure functions over source text:
 * they run on the repository and, in the same test, on a small made-up tree
 * that breaks every rule, so a rule that stops matching anything is noticed.
 */
import { posix } from 'node:path';

/** Repo-relative POSIX path → source text. */
export type SourceTree = ReadonlyMap<string, string>;

const PLUGINS = 'src/plugins/';
const PLUGIN_LIST = 'src/plugins/builtin.ts';
const ADMIN = 'apps/admin-next/src/';
const FEATURES = `${ADMIN}features/`;

interface Edge {
  readonly from: string;
  /** Repo-relative path, or the bare specifier of a package. */
  readonly to: string;
}

function edges(tree: SourceTree): Edge[] {
  return [...tree].flatMap(([from, text]) =>
    [...text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => {
      const target = match[1] ?? '';
      const to = target.startsWith('.')
        ? posix.join(posix.dirname(from), target)
        : target.startsWith('@/')
          ? `${ADMIN}${target.slice(2)}`
          : target;
      return { from, to };
    }),
  );
}

/** The directory of `root` that owns `path`; undefined for files directly in `root`. */
function ownerIn(root: string, path: string): string | undefined {
  if (!path.startsWith(root)) {
    return undefined;
  }
  const [directory, rest] = path.slice(root.length).split('/');
  return rest === undefined ? undefined : directory;
}

/**
 * `importer -> plugin` for every import of a concrete plugin from outside its
 * directory. Only the built-in list registers plugins, so it is always allowed.
 */
export function pluginImports(tree: SourceTree): string[] {
  return edges(tree).flatMap(({ from, to }) => {
    const plugin = ownerIn(PLUGINS, to);
    return plugin === undefined || from === PLUGIN_LIST || ownerIn(PLUGINS, from) === plugin
      ? []
      : [`${from} -> ${plugin}`];
  });
}

/** Files that import the built-in list: the composition roots. */
export function pluginListImporters(tree: SourceTree): string[] {
  return edges(tree)
    .filter(({ to }) => to === PLUGIN_LIST)
    .map(({ from }) => from);
}

/** Plugin files that reach for the core tables instead of storing data of their own. */
export function pluginSchemaAccess(tree: SourceTree): string[] {
  return edges(tree)
    .filter(
      ({ from, to }) =>
        ownerIn(PLUGINS, from) !== undefined && (to.startsWith('src/store/schema/') || to.startsWith('drizzle-orm')),
    )
    .map(({ from }) => from);
}

/**
 * `file names plugin` for every core file that carries a plugin's id as a string
 * literal. The built-in list registers plugins, so it may name them.
 */
export function pluginNamesInCore(tree: SourceTree, exempt: ReadonlySet<string>): string[] {
  const plugins = new Set(
    [...tree.keys()].flatMap((path) => {
      const plugin = ownerIn(PLUGINS, path);
      return plugin === undefined || exempt.has(plugin) ? [] : [plugin];
    }),
  );
  return [...tree].flatMap(([path, text]) =>
    path.startsWith('src/') && path !== PLUGIN_LIST
      ? [...plugins]
          .filter((plugin) => ownerIn(PLUGINS, path) !== plugin && new RegExp(`['"\`]${plugin}['"\`]`).test(text))
          .map((plugin) => `${path} names ${plugin}`)
      : [],
  );
}

/** Core files that compare a plugin id with a literal, whatever word the id is. */
export function pluginIdBranches(tree: SourceTree): string[] {
  return [...tree].flatMap(([path, text]) =>
    path.startsWith('src/') && !path.startsWith(PLUGINS) && /plugin_?id\b\s*(?:[!=]==?|,)\s*['"`]/i.test(text)
      ? [path]
      : [],
  );
}

/**
 * `importer -> feature` for every import of an Admin feature module outside the
 * places that register one: its route files, the navigation and the locales.
 */
export function featureImports(tree: SourceTree): string[] {
  return edges(tree).flatMap(({ from, to }) => {
    const feature = ownerIn(FEATURES, to);
    const registers =
      from.startsWith(`${ADMIN}routes/`) || from === `${ADMIN}nav.ts` || from === `${ADMIN}locales/resources.ts`;
    return feature === undefined || registers || ownerIn(FEATURES, from) === feature ? [] : [`${from} -> ${feature}`];
  });
}
