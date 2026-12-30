/**
 * The helpers the catalog tests share, and the two request helpers the display
 * tests use as well: a concrete path per surface spec, a credential for the gate,
 * the request path of the detail view, and a body reader.
 */
import type { EndpointSpec } from '@surowan/admin-surface';
import { type ApiKeyMode, permissionsFromMode } from '../../src/ingress/admin/api-keys.ts';
import type { ProgrammaticCredential } from '../../src/ingress/admin/credential-gate.ts';

/** A concrete path segment per positional, so a spec can be resolved like a request. */
export function concreteSegments(spec: EndpointSpec): string[] {
  const values = new Map(
    (spec.positional ?? []).map((arg) => [arg.name, arg.values?.[0] ?? (arg.kind === 'decimal' ? '7' : 'value')]),
  );
  return spec.path.split('/').map((part) => (part.startsWith(':') ? (values.get(part.slice(1)) ?? 'value') : part));
}

export function credential(mode: ApiKeyMode = 'all'): ProgrammaticCredential {
  return {
    kind: 'api_key',
    id: 1n,
    name: 'catalog-test',
    mode,
    // The same mapping key creation uses, so a change to the modes cannot leave
    // these fixtures exercising a permission set the server never issues.
    permissions: permissionsFromMode(mode),
    fingerprint: null,
    secret: null,
  };
}

/** The detail view of one route. */
export function showPath(method: string, path: string): string {
  return `/api/catalog/command?method=${encodeURIComponent(method)}&path=${encodeURIComponent(path)}`;
}

/** `Response.json()` is `unknown` under Node's types; the tests index into bodies freely. */
export async function readJson(response: Response): Promise<any> {
  return await response.json();
}
