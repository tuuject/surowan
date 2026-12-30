/**
 * The helpers the API catalog tests share: a concrete path per surface spec, a
 * credential for the gate, and the request path of the detail view.
 */
import type { EndpointSpec } from '@surowan/admin-surface';
import type { ApiKeyMode } from '../../src/ingress/admin/api-keys.ts';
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
    permissions: {
      read_all: true,
      write_all: mode === 'read_write' || mode === 'all',
      execute_paid_operations: mode === 'read_paid' || mode === 'all',
    },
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
