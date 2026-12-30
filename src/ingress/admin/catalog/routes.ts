import { json } from '../../../admin-api/http.ts';
import type { ApiKeyPermissions } from '../api-keys.ts';
import {
  browseCatalog,
  CATALOG_CONTRACT_HEADER,
  CATALOG_CONTRACT_VERSION,
  type CatalogCaller,
  CatalogQueryError,
  catalogCommandView,
  catalogGroupView,
  searchCatalog,
} from './index.ts';

/**
 * `/api/catalog*`: the read-only discovery surface a thin client browses before
 * it can call anything. Every answer carries `contract_version` in its body and
 * in the `x-surowan-catalog-contract` response header, so a newer client can
 * refuse an older server instead of guessing at a field that is missing.
 *
 * `permissions` and `caller` are the caller's, per request: a panel session holds
 * every grant but never reaches the programmatic-only routes, an API key or
 * paired client reaches those and only the grants it was issued, and `allowed`
 * reports what that caller may actually run.
 */
export function createCatalogAdminHandler() {
  /**
   * Every answer, success or refusal, carries the contract version: a client
   * that is too new for this server should learn that from a 400 as well. The
   * body of a refusal carries no `contract_version`; the header is the promise.
   */
  const permitted = (body: object, status = 200): Response => {
    const response = json(body, status);
    response.headers.set(CATALOG_CONTRACT_HEADER, String(CATALOG_CONTRACT_VERSION));
    return response;
  };

  /** One value per key: a repeated scalar parameter is ambiguous, so it is refused. */
  const scalarParam = (url: URL, key: string): string | undefined => {
    const values = url.searchParams.getAll(key);
    if (values.length > 1) {
      throw new CatalogQueryError(`${key} must appear at most once.`);
    }
    return values[0];
  };

  return {
    handle(
      request: Request,
      url: URL,
      segments: readonly string[],
      permissions: ApiKeyPermissions,
      caller: CatalogCaller,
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
          const group = scalarParam(url, 'group');
          if (group === undefined || group.length === 0) {
            return permitted(
              { error: 'invalid_query', message: 'group is required, for example ?group=invocations' },
              400,
            );
          }
          const view = catalogGroupView(group, permissions, caller);
          return view === null
            ? permitted({ error: 'not_found', message: `Unknown catalog group: ${group}` }, 404)
            : permitted(view);
        }
        if (route === 'catalog/search') {
          return permitted(
            searchCatalog(
              {
                query: scalarParam(url, 'query'),
                offset: scalarParam(url, 'offset'),
                limit: scalarParam(url, 'limit'),
              },
              permissions,
              caller,
            ),
          );
        }
        return permitted(
          catalogCommandView(
            { method: scalarParam(url, 'method'), path: scalarParam(url, 'path') },
            permissions,
            caller,
          ),
        );
      } catch (error) {
        if (error instanceof CatalogQueryError) {
          return permitted({ error: 'invalid_query', message: error.message }, 400);
        }
        throw error;
      }
    },
  };
}
