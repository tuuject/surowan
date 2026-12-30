import { json } from '../../../admin-api/http.ts';
import type { ApiKeyPermissions } from '../api-keys.ts';
import { browseCatalog, CatalogQueryError, catalogCommandView, catalogGroupView, searchCatalog } from './index.ts';

/**
 * `/api/catalog*`: the read-only discovery surface a thin client browses before
 * it can call anything. Every route answers `contract_version` so a newer client
 * can refuse an older server instead of guessing at a field that is missing.
 *
 * `permissions` is the caller's, per request: a panel session holds every grant,
 * an API key or paired client only the ones it was issued, and `allowed` in the
 * catalog reports what that caller may actually run.
 */
export function createCatalogAdminHandler() {
  const permitted = (body: object): Response => json(body);

  return {
    handle(
      request: Request,
      url: URL,
      segments: readonly string[],
      permissions: ApiKeyPermissions,
    ): Response | undefined {
      if (request.method !== 'GET') {
        return undefined;
      }
      const route = segments.join('/');
      if (
        route !== 'catalog' &&
        route !== 'catalog/groups' &&
        route !== 'catalog/search' &&
        route !== 'catalog/command'
      ) {
        return undefined;
      }
      try {
        if (route === 'catalog') {
          return permitted(browseCatalog());
        }
        if (route === 'catalog/groups') {
          const group = url.searchParams.get('group');
          if (group === null || group.length === 0) {
            return json({ error: 'invalid_query', message: 'group is required, for example ?group=invocations' }, 400);
          }
          const view = catalogGroupView(group, permissions);
          return view === null
            ? json({ error: 'not_found', message: `Unknown catalog group: ${group}` }, 404)
            : permitted(view);
        }
        if (route === 'catalog/search') {
          return permitted(
            searchCatalog(
              {
                query: url.searchParams.get('query') ?? undefined,
                offset: url.searchParams.get('offset') ?? undefined,
                limit: url.searchParams.get('limit') ?? undefined,
              },
              permissions,
            ),
          );
        }
        return permitted(
          catalogCommandView(
            {
              method: url.searchParams.get('method') ?? undefined,
              path: url.searchParams.get('path') ?? undefined,
            },
            permissions,
          ),
        );
      } catch (error) {
        if (error instanceof CatalogQueryError) {
          return json({ error: 'invalid_query', message: error.message }, 400);
        }
        throw error;
      }
    },
  };
}
