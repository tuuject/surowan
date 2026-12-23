/**
 * The panel has no anonymous account creation: the first administrator comes
 * from the server shell. The only writes a caller without credentials may
 * reach are the sign-in and sign-out exchanges and the pairing claim, whose
 * whole point is obtaining (or dropping) a credential. Every other write
 * route, declared or session-only, answers 401 before its handler runs.
 *
 * Ways this can fail, each pinned below:
 * - a new session-only route is declared public without being one of the sign-in exchanges;
 * - a declared write route forgets the auth gate and runs its handler for an anonymous caller.
 */
import { ADMIN_SURFACE_SPECS } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import { SESSION_ONLY_ROUTES } from '../../scripts/docs/interface-catalog/session-routes.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { fixture, request } from './fixtures.ts';

const ANONYMOUS_WRITES = new Set([
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'POST /api/auth/pairing',
  'POST /api/auth/passkeys/login/options',
  'POST /api/auth/passkeys/login/verify',
  'POST /api/pairing/claim',
]);

test('only the sign-in exchanges and the pairing claim are declared public writes', () => {
  const publicWrites = SESSION_ONLY_ROUTES.filter((route) => route.method !== 'GET' && route.access === 'public').map(
    (route) => `${route.method} ${route.path}`,
  );
  expect(publicWrites.filter((route) => !ANONYMOUS_WRITES.has(route))).toEqual([]);
});

test('every other write route rejects a caller without credentials', async () => {
  const { store, configStore } = await fixture();
  const server = new AdminServer({ store, configStore });
  const writes = [
    ...ADMIN_SURFACE_SPECS.filter((spec) => spec.method !== 'GET').map((spec) => ({
      method: spec.method,
      path: `/api/${spec.path}`,
    })),
    ...SESSION_ONLY_ROUTES.filter((route) => route.method !== 'GET').map((route) => ({
      method: route.method,
      path: route.path,
    })),
  ].filter((route) => !ANONYMOUS_WRITES.has(`${route.method} ${route.path}`));
  expect(writes.length).toBeGreaterThan(50);
  const reached: string[] = [];
  for (const { method, path } of writes) {
    const concrete = path.replace(/:[a-z_]+/gi, '1');
    const response = await server.handle(
      request(concrete, { method, headers: { 'content-type': 'application/json' }, body: '{}' }),
    );
    // Without admin.public_url the whole passkey group answers 404 passkeys_disabled before any write.
    const body = (await response.clone().json()) as { error?: string };
    const gatedOff =
      response.status === 404 && (body.error === 'passkeys_disabled' || body.error === 'mcp_oauth_disabled');
    if (response.status !== 401 && !gatedOff) {
      reached.push(`${method} ${path} -> ${response.status}`);
    }
  }
  expect(reached).toEqual([]);
});
