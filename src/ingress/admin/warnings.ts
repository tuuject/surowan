import { json } from '../../admin-api/http.ts';
import type { ImConnectionRegistry } from '../../platform/im-connection.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import type { SecretStore } from '../../platform/secrets.ts';
import {
  type McpServerAvailability,
  standingWarnings,
  WARNING_DEFINITIONS,
  type WarningCategory,
  type WarningDefinition,
} from '../../platform/warning-catalog.ts';
import { AdminQueryError, optionalFilter, parseId } from '../../store/admin-query/common.ts';
import { parseAsOfId, parseWindow } from '../../store/admin-query/listing.ts';
import type { BusinessStore } from '../../store/store.ts';
import type { WarningService } from '../../store/warnings.ts';
import { invalidApiKeys } from './api-keys.ts';

const LIST_PARAMS = new Set(['limit', 'offset', 'as_of', 'unread']);

export interface WarningsAdminDeps {
  readonly warnings: WarningService;
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  /** Live per-IM state; standing warnings follow it on every read. */
  readonly connections: Pick<ImConnectionRegistry, 'get'>;
  /** Live per-alias MCP states; absent outside `serve`, where no MCP runs. */
  readonly mcpServerStates?: (() => readonly McpServerAvailability[]) | undefined;
  /** Scrubs known secret values from prompt-derived warning names, like the prompt views do. */
  readonly secrets?: Pick<SecretStore, 'redact'> | undefined;
}

function categoryOf(code: string): WarningCategory {
  return (WARNING_DEFINITIONS as Record<string, WarningDefinition>)[code]?.category ?? 'runtime';
}

/**
 * Warnings are a read-mostly control surface: listing includes the standing
 * warnings derived from the active configuration, while only stored event
 * warnings can be marked read or cleared.
 */
export function createWarningsAdminHandler(deps: WarningsAdminDeps) {
  const { warnings, store, configStore, connections, secrets } = deps;

  const list = (url: URL): Response => {
    for (const key of url.searchParams.keys()) {
      if (!LIST_PARAMS.has(key)) {
        throw new AdminQueryError('invalid_query', 'Warnings listing accepts only limit, offset, as_of and unread');
      }
    }
    const window = parseWindow({ limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') });
    const asOfParam = optionalFilter(url.searchParams.get('as_of'));
    const unreadParam = url.searchParams.get('unread');
    if (
      unreadParam !== null &&
      unreadParam !== '1' &&
      unreadParam !== 'true' &&
      unreadParam !== '0' &&
      unreadParam !== 'false'
    ) {
      throw new AdminQueryError('invalid_query', 'unread must be 1, true, 0 or false');
    }
    const page = warnings.list({
      ...window,
      asOf: asOfParam === undefined ? undefined : parseAsOfId(asOfParam),
      unreadOnly: unreadParam === '1' || unreadParam === 'true',
    });
    const now = new Date();
    const invalidKeys = invalidApiKeys(store.orm);
    return json({
      generated_at: now.toISOString(),
      standing: [
        ...standingWarnings(configStore.current().config, connections, now, deps.mcpServerStates?.() ?? [], secrets),
        ...(invalidKeys.length === 0
          ? []
          : [
              {
                kind: 'standing',
                code: 'api_key_invalid_permissions',
                category: categoryOf('api_key_invalid_permissions'),
                severity: 'warning',
                variables: {
                  keys: invalidKeys.map((key) => ({ id: key.id, name: key.name, prefix: key.prefix })),
                },
                updated_at: now.toISOString(),
              },
            ]),
      ],
      items: page.items.map((item) => ({
        id: item.id.toString(),
        kind: 'event',
        code: item.code,
        category: categoryOf(item.code),
        severity: item.severity,
        variables: item.variables,
        created_at: item.created_at,
        updated_at: item.updated_at,
        read_at: item.read_at,
      })),
      total: page.total,
      limit: window.limit,
      offset: window.offset,
      as_of: page.asOf.toString(),
      new_count: page.newCount,
      unread_count: warnings.unreadCount(),
    });
  };

  return {
    async handle(request: Request, url: URL, segments: readonly string[]): Promise<Response | undefined> {
      if (segments[0] !== 'warnings') {
        return undefined;
      }
      if (segments.length === 1) {
        if (request.method === 'GET') {
          return list(url);
        }
        if (request.method === 'DELETE') {
          return json({ cleared: warnings.clear() });
        }
        return json({ error: 'method_not_allowed', message: 'Unsupported Warnings operation' }, 405);
      }
      if (segments.length === 3 && segments[2] === 'read') {
        if (request.method !== 'POST') {
          return json({ error: 'method_not_allowed', message: 'Unsupported Warnings operation' }, 405);
        }
        const item = warnings.markRead(parseId(segments[1] ?? '', 'id'));
        if (item === null) {
          throw new AdminQueryError('warning_not_found', 'Warning does not exist', 404);
        }
        return json({
          item: {
            id: item.id.toString(),
            kind: 'event',
            code: item.code,
            category: categoryOf(item.code),
            severity: item.severity,
            variables: item.variables,
            created_at: item.created_at,
            updated_at: item.updated_at,
            read_at: item.read_at,
          },
        });
      }
      throw new AdminQueryError('not_found', 'Unknown warnings route', 404);
    },
  };
}
