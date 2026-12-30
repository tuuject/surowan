import type { DisplayBlock } from '../blocks.ts';
import { DECLARATIONS as ACTIVITY } from './activity.ts';
import { DECLARATIONS as CONFIGURATION } from './configuration.ts';
import { DECLARATIONS as INSPECTION } from './inspection.ts';
import { DECLARATIONS as INTERFACE } from './interface.ts';
import type { Declaration } from './reads.ts';

/**
 * The routes that declare how to show themselves, keyed by command name.
 *
 * Registering by command name rather than by path keeps the two commands of one
 * route (`telegram token` and `telegram token clear`) apart, and
 * `hasDisplayDeclaration` lets the API catalog report whether a route has one.
 * The declarations themselves live in one module per topic; this file is the
 * registry the wrapper reads.
 */
const DECLARATIONS: ReadonlyMap<string, Declaration> = new Map<string, Declaration>([
  ...CONFIGURATION,
  ...ACTIVITY,
  ...INSPECTION,
  ...INTERFACE,
]);

/** Whether the route of `command` can render itself as blocks. */
export function hasDisplayDeclaration(command: string): boolean {
  return DECLARATIONS.has(command);
}

/**
 * The blocks of one response body, or `undefined` when the route has no
 * declaration. A declaration that throws is treated as absent, so a route whose
 * body changed under it falls back to its JSON instead of failing.
 */
export function renderDisplay(command: string, body: unknown): readonly DisplayBlock[] | undefined {
  const declaration = DECLARATIONS.get(command);
  if (declaration === undefined) {
    return undefined;
  }
  try {
    return declaration(body);
  } catch {
    return undefined;
  }
}

/**
 * The blocks of one declaration, for a caller that already holds a body: the
 * tests use it to feed the shapes a route can answer without standing one up.
 */
export function declarationBlocks(command: string, body: unknown): readonly DisplayBlock[] {
  const declaration = DECLARATIONS.get(command);
  if (declaration === undefined) {
    throw new Error(`No display declaration for ${command}`);
  }
  return declaration(body);
}

/** Every declared command, for the test that binds the registry to the surface. */
export function displayCommands(): readonly string[] {
  return [...DECLARATIONS.keys()];
}
