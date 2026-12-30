import type { EndpointSpec } from '../types.ts';

/**
 * The interface a thin client discovers at runtime: the API catalog and the
 * Help Center. Both are read-only and answered from the same tables the panel
 * and the MCP server use, so a client can learn a route, its parameters, its
 * grant and the manual page that documents it without shipping a second copy.
 *
 * `mcp: false` is deliberate: the MCP server already publishes the same content
 * as `surowan_help` and `surowan_docs_*`, so adding tools here would duplicate
 * them. The rows still belong to the surface, because a programmatic credential
 * must pass `findSurfaceSpec` to reach the routes at all.
 *
 * `cli: false` means the retired Node CLI has no dedicated command for them; the
 * replacement client calls them through its generic `exec <method> <path>`.
 */
export const CATALOG_SPECS: readonly EndpointSpec[] = [
  {
    command: 'catalog browse',
    method: 'GET',
    path: 'catalog',
    cli: false,
    mcp: false,
    summary: 'List the API catalog groups, each with its route count, without listing every route',
  },
  {
    command: 'catalog group',
    method: 'GET',
    path: 'catalog/groups',
    cli: false,
    mcp: false,
    params: ['group'],
    paramDocs: {
      group:
        'Required. Catalog group id from catalog browse, for example invocations; a group with no reachable route answers 404',
    },
    summary: 'List the commands of one catalog group with method, path, permission and confirmation',
  },
  {
    command: 'catalog search',
    method: 'GET',
    path: 'catalog/search',
    cli: false,
    mcp: false,
    params: ['query', 'offset', 'limit'],
    paramDocs: {
      query: 'Optional. Keywords, a command name or a route path; omit to list the whole catalog in table order',
      offset: 'Optional. Result offset from the next_offset of the previous page; a decimal integer, default 0',
      limit: 'Optional. Results per page, 1–50; a decimal integer, default 10',
    },
    summary: 'Search the API catalog by keyword and page through the ranked commands',
  },
  {
    command: 'catalog show',
    method: 'GET',
    path: 'catalog/command',
    cli: false,
    mcp: false,
    params: ['method', 'path'],
    paramDocs: {
      method: 'Required. HTTP method of the route, one of GET, POST, PUT, PATCH, DELETE',
      path: 'Required. Route path below /api, as a template (/api/invocations/:id) or a filled path (/api/invocations/42); a filled path must satisfy the positional grammar',
    },
    summary:
      'Describe every command of one route: parameters, request body kind, permission, confirmation, revision source and the manual page that documents it',
  },
  {
    command: 'docs index',
    method: 'GET',
    path: 'docs',
    cli: false,
    mcp: false,
    params: ['parent'],
    paramDocs: {
      parent:
        'Optional. Category id from a previous index result, for example manual/en/guides. Omit to list categories.',
    },
    summary: 'Browse the Help Center: categories, or the documents and subcategories of one category',
  },
  {
    command: 'docs search',
    method: 'GET',
    path: 'docs/search',
    cli: false,
    mcp: false,
    params: ['query', 'locale', 'limit'],
    paramDocs: {
      query: 'Required. Keywords, a phrase or a short question, at most 200 characters.',
      locale:
        'Optional. Restrict manual pages to one language (zh or en); skill documents are always included. Default all.',
      limit: 'Optional. Maximum hits to return, 1–20. Default 8.',
    },
    summary: 'Search the Help Center by keyword and return ranked hits with a snippet',
  },
  {
    command: 'docs read',
    method: 'GET',
    path: 'docs/read',
    cli: false,
    mcp: false,
    params: ['id', 'section', 'offset', 'limit', 'full'],
    paramDocs: {
      id: 'Required. Document id from the Help Center index or search results',
      section: 'Optional. Section slug or heading title; its subsections are included',
      offset: 'Optional. UTF-8 byte offset: the next_offset of the previous page. Default 0.',
      limit: 'Optional. Maximum UTF-8 bytes to return, 4–262144. Default 32768.',
      full: 'Optional. Raise the default page size so a whole document can be returned if it fits',
    },
    summary: 'Read one Help Center document or section, with UTF-8 pagination for long pages',
  },
];
