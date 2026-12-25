/**
 * Typed extension points between plugins: how one plugin publishes a contract
 * and how the plugins that depend on it contribute values.
 */

/** Dotted, lowercase: `<owner>.<contract>`, e.g. `web-search.providers`. */
const EXTENSION_POINT_PATTERN = /^[a-z][a-z0-9-]{0,63}(\.[a-z][a-z0-9-]{0,63}){1,3}$/;

/**
 * A typed extension contract one plugin publishes for the plugins that depend
 * on it. The type parameter is the value a contributor hands over; nothing is
 * shared at runtime beyond the point's name, so the contract stays explicit.
 */
export interface ExtensionPoint<T> {
  readonly name: string;
  /**
   * Identity of one contribution. When set, `loadPlugins` rejects a second
   * contribution carrying the same identity, which is what keeps a provider id
   * (or any other key the host resolves by name) unique across plugins.
   */
  readonly identify?: (value: T) => string;
}

/**
 * The erased shape a plugin list carries. Keeping it separate is what lets
 * `AgentPlugin` hold points of any value type: `identify` only ever runs on a
 * value the point itself produced, so `never` as its parameter is safe here.
 */
export interface ExtensionPointLike {
  readonly name: string;
  readonly identify?: (value: never) => string;
}

/** Reads the values contributed to one extension point, in plugin load order. */
export type ReadExtensions = <T>(point: ExtensionPoint<T>) => readonly T[];

/** Declares one extension point. Modules keep the returned value as the contract. */
export function defineExtensionPoint<T>(name: string, identify?: (value: T) => string): ExtensionPoint<T> {
  return identify === undefined ? { name } : { name, identify };
}

/** One value a plugin contributes to an extension point it declared a dependency on. */
export interface ExtensionContribution<T> {
  readonly point: ExtensionPoint<T>;
  readonly value: T;
}

/** One contribution as the plugin list sees it, before its point is typed. */
export interface ExtensionContributionLike {
  readonly point: ExtensionPointLike;
  readonly value: unknown;
}

/** Type helper for a plugin module's `extensions` list. */
export function contribute<T>(point: ExtensionPoint<T>, value: T): ExtensionContribution<T> {
  return { point, value };
}

/** The part of a plugin definition this module reads. */
interface ExtendingPlugin {
  readonly id: string;
  readonly dependencies?: readonly string[];
  readonly extensionPoints?: readonly ExtensionPointLike[];
  readonly extensions?: readonly ExtensionContributionLike[];
}

interface DeclaredExtensionPoint {
  readonly owner: string;
  readonly point: ExtensionPointLike;
}

/** Extension point name → declaring plugin and its point. A name has exactly one owner. */
export function collectExtensionPoints(
  plugins: readonly ExtendingPlugin[],
): ReadonlyMap<string, DeclaredExtensionPoint> {
  const owners = new Map<string, DeclaredExtensionPoint>();
  for (const plugin of plugins) {
    for (const point of plugin.extensionPoints ?? []) {
      if (!EXTENSION_POINT_PATTERN.test(point.name)) {
        throw new Error(`Plugin ${plugin.id} declares an invalid extension point: ${point.name}`);
      }
      const existing = owners.get(point.name);
      if (existing !== undefined) {
        throw new Error(`Duplicate extension point ${point.name}: declared by ${existing.owner} and ${plugin.id}`);
      }
      owners.set(point.name, { owner: plugin.id, point });
    }
  }
  return owners;
}

/**
 * Resolves every contribution against the plugin that published its point.
 * A contribution is only legal from a plugin that declares that publisher as a
 * direct dependency, and any identity the point asks for stays unique.
 */
export function collectExtensions(
  plugins: readonly ExtendingPlugin[],
  owners: ReadonlyMap<string, DeclaredExtensionPoint>,
): ReadonlyMap<string, readonly unknown[]> {
  const values = new Map<string, unknown[]>();
  for (const point of owners.keys()) {
    values.set(point, []);
  }
  const identities = new Map<string, Map<string, string>>();
  for (const plugin of plugins) {
    const dependencies = new Set(plugin.dependencies ?? []);
    for (const contribution of plugin.extensions ?? []) {
      const declared = owners.get(contribution.point.name);
      if (declared === undefined) {
        throw new Error(`Plugin ${plugin.id} contributes to unknown extension point ${contribution.point.name}`);
      }
      if (!dependencies.has(declared.owner)) {
        throw new Error(
          `Plugin ${plugin.id} contributes to ${contribution.point.name} without depending on ${declared.owner}`,
        );
      }
      // The owner's declaration is the contract: a contributor that builds its
      // own point object by the same name cannot opt out of identity checks.
      const identify = declared.point.identify;
      if (identify !== undefined) {
        const seen = identities.get(contribution.point.name) ?? new Map<string, string>();
        identities.set(contribution.point.name, seen);
        const identity = identify(contribution.value as never);
        const previous = seen.get(identity);
        if (previous !== undefined) {
          throw new Error(
            `Duplicate ${contribution.point.name} contribution ${identity}: ${previous} and ${plugin.id}`,
          );
        }
        seen.set(identity, plugin.id);
      }
      values.get(contribution.point.name)?.push(contribution.value);
    }
  }
  return values;
}
