import type { AdminAccess, EndpointSpec } from '../types.ts';
import { AUDIT_SPECS } from './audit.ts';
import { AUTH_SPECS } from './auth.ts';
import { CATALOG_SPECS } from './catalog.ts';
import { CHAT_SPECS } from './chats.ts';
import { CONTROL_SPECS } from './control.ts';
import { DECISION_GATE_SPECS } from './decision-gate.ts';
import { DICTIONARY_SPECS } from './dictionary.ts';
import { IMAGE_SPECS } from './image.ts';
import { MCP_SERVER_SPECS } from './mcp-servers.ts';
import { MEMORY_SPECS } from './memory.ts';
import { MOUTHPIECE_SPECS } from './mouthpiece.ts';
import { PLAYGROUND_SPECS } from './playground.ts';
import { PROMPT_SPECS } from './prompts.ts';
import { PROVIDER_SPECS } from './providers.ts';
import { RECURRING_ALARM_SPECS } from './recurring-alarms.ts';
import { SEARCH_SPECS } from './search.ts';
import { ADMIN_SPECS, DISCORD_SPECS, STICKER_SET_SPECS, TELEGRAM_SPECS, WARNING_SPECS } from './settings.ts';
import { TUNING_SPECS } from './tuning.ts';

/**
 * Every Admin Panel operation, as data. The panel's `/api` dispatch is the
 * source of truth; a route added there belongs here too, and `commands` lists
 * whatever is registered so the surface stays auditable.
 */
export const ADMIN_SURFACE_SPECS: readonly EndpointSpec[] = [
  ...AUDIT_SPECS,
  ...AUTH_SPECS,
  ...CONTROL_SPECS,
  ...DECISION_GATE_SPECS,
  ...RECURRING_ALARM_SPECS,
  ...TUNING_SPECS,
  ...DICTIONARY_SPECS,
  ...PROVIDER_SPECS,
  ...CHAT_SPECS,
  ...PROMPT_SPECS,
  ...SEARCH_SPECS,
  ...MCP_SERVER_SPECS,
  ...IMAGE_SPECS,
  ...MEMORY_SPECS,
  ...MOUTHPIECE_SPECS,
  ...TELEGRAM_SPECS,
  ...DISCORD_SPECS,
  ...STICKER_SET_SPECS,
  ...WARNING_SPECS,
  ...ADMIN_SPECS,
  ...CATALOG_SPECS,
  ...PLAYGROUND_SPECS,
];

/** The CLI-facing subset: first-class and session-only routes are filtered out. */
export const PANEL_SPECS: readonly EndpointSpec[] = ADMIN_SURFACE_SPECS.filter(
  (spec) => spec.cli !== false && !spec.path.startsWith('auth/') && !spec.path.startsWith('api-keys'),
);

const BY_COMMAND = new Map(PANEL_SPECS.map((spec) => [spec.command, spec]));

/** The longest-match command lookup, so `prompt save` wins over `prompt`. */
export function findPanelSpec(
  words: readonly string[],
): { readonly spec: EndpointSpec; readonly rest: readonly string[] } | undefined {
  for (let length = words.length; length > 0; length -= 1) {
    const spec = BY_COMMAND.get(words.slice(0, length).join(' '));
    if (spec !== undefined) {
      return { spec, rest: words.slice(length) };
    }
  }
  return undefined;
}

/** Command words that share a first word, for a targeted "did you mean" list. */
export function panelCommandsStartingWith(prefix: string): readonly string[] {
  return PANEL_SPECS.map((spec) => spec.command).filter((command) => command.startsWith(`${prefix} `));
}

/** The permission a key needs; methods default to read/write, explicit overrides win. */
export function specAccess(spec: EndpointSpec): AdminAccess {
  if (spec.access !== undefined) {
    return spec.access;
  }
  return spec.method === 'GET' ? 'read' : 'write';
}

/** Account, credential and API-key routes stay out of the MCP tool catalog. */
export function specIsMcpExposed(spec: EndpointSpec): boolean {
  return spec.mcp !== false && !spec.path.startsWith('auth/') && !spec.path.startsWith('api-keys');
}

export interface SurfaceMatch {
  readonly spec: EndpointSpec;
  readonly positionals: Readonly<Record<string, string>>;
}

/**
 * Every spec a concrete request path resolves to, in table order. Two commands
 * may share one method and path (`telegram token` and `telegram token clear`),
 * so a caller that must report both cannot stop at the first match.
 */
export function findSurfaceSpecs(method: string, segments: readonly string[]): readonly SurfaceMatch[] {
  const found: SurfaceMatch[] = [];
  for (const spec of ADMIN_SURFACE_SPECS) {
    if (spec.method !== method) {
      continue;
    }
    const pattern = spec.path.split('/');
    if (pattern.length !== segments.length) {
      continue;
    }
    const positionals: Record<string, string> = {};
    let matches = true;
    for (let index = 0; index < pattern.length; index += 1) {
      const part = pattern[index];
      const segment = segments[index];
      if (part === undefined || segment === undefined) {
        matches = false;
        break;
      }
      if (part.startsWith(':')) {
        positionals[part.slice(1)] = segment;
      } else if (part !== segment) {
        matches = false;
        break;
      }
    }
    if (matches) {
      found.push({ spec, positionals });
    }
  }
  return found;
}

/**
 * Resolve a concrete request path against the declarative surface. `segments`
 * are the path below `/api`, already decoded by the URL parser.
 */
export function findSurfaceSpec(method: string, segments: readonly string[]): SurfaceMatch | undefined {
  return findSurfaceSpecs(method, segments)[0];
}
