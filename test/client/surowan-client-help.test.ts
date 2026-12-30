/**
 * `help` and `docs`, end to end: the progressive-disclosure surface an agent
 * uses, read from the running server's own interface catalog and packed manual.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import {
  CLIENT_E2E_REQUIRED,
  clientHarness,
  errorOf,
  goAvailable,
  installClientHooks,
  jsonOf,
  loginWithKey,
} from './surowan-client-harness.ts';

const go = goAvailable();

installClientHooks();

describe.skipIf(!go && !CLIENT_E2E_REQUIRED)('surowan-client help and docs', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    await clientHarness();
  }, 300_000);

  test('help walks the built-ins, a group, a search and one command', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    const overview = await client.run(home, ['help']);
    expect(overview.code, overview.stderr).toBe(0);
    expect(overview.stdout).toContain('Commands:');
    expect(overview.stdout).toContain('exec');
    // With a credential, the server's own API is listed too.
    expect(overview.stdout).toContain('invocations');
    expect(overview.stdout).toContain('API catalog');

    const group = await client.run(home, ['help', 'invocations']);
    expect(group.code, group.stderr).toBe(0);
    expect(group.stdout).toContain('invocation list');
    expect(group.stdout).toContain('invocation show');

    const search = await client.run(home, ['help', 'search', 'replay']);
    expect(search.code, search.stderr).toBe(0);
    expect(search.stdout).toContain('invocation replay');

    const command = await client.run(home, ['help', 'get', '/api/overview']);
    expect(command.code, command.stderr).toBe(0);
    expect(command.stdout).toContain('overview');
    expect(command.stdout).toContain('summary');
    // A hit ends with how to call it, never with the miss note. The route a
    // command shares with another one still reports a hit.
    expect(command.stdout).toContain('`surowan-client exec GET /api/overview`');
    expect(command.stdout).not.toContain('No command matched');
    const shared = await client.run(home, ['help', 'patch', '/api/telegram']);
    expect(shared.code, shared.stderr).toBe(0);
    expect(shared.stdout).toContain('`surowan-client exec PATCH /api/telegram`');
    expect(shared.stdout).not.toContain('No command matched');
    // A miss says so instead of claiming a command exists.
    const miss = await client.run(home, ['help', 'get', '/api/nothing-here']);
    expect(miss.code, miss.stderr).toBe(0);
    expect(miss.stdout).toContain('No command matched');
    expect(miss.stdout).not.toContain('Call it with');

    const document = jsonOf(await client.run(home, ['help', '--json']));
    expect(Array.isArray(document.commands)).toBe(true);
    expect(document.credential).toBe('api_key');
    expect(JSON.stringify(document.groups)).toContain('invocations');

    // A group that does not exist is the server's own 404.
    const unknown = await client.run(home, ['help', 'nope']);
    expect(unknown.code).toBe(1);
    expect(errorOf(unknown).error).toBe('not_found');
  });

  test('help without a credential says what to do first', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const result = await client.run(home, ['help']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Commands:');
    // No endpoint is configured at all, which is a different problem from a
    // credential that belongs to another endpoint.
    expect(result.stdout).toContain('no endpoint is configured');
    expect(result.stdout).toContain('auth pair');
    expect(result.stdout).toContain('--endpoint');
  });

  /**
   * `help <METHOD> <PATH>` hands out manual pointers; every one of them has to be
   * a document the Help Center can actually read, generated route tables
   * included.
   */
  test('every documentation pointer help prints can be read back', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    const detail = await client.run(home, ['help', 'patch', '/api/telegram', '--json']);
    expect(detail.code, detail.stderr).toBe(0);
    const view = JSON.parse(detail.stdout) as {
      commands: Array<{
        documentation: { pages: Array<{ kind: string; locale: string; id: string; section: string | null }> };
      }>;
    };
    const pages = view.commands.flatMap((command) => command.documentation.pages);
    expect(pages.length).toBeGreaterThan(0);
    // Both kinds are present, which is what makes this a real check of the
    // generated pages too.
    expect(new Set(pages.map((page) => page.kind))).toEqual(new Set(['reference', 'route-table']));
    for (const page of pages) {
      const args = ['docs', 'read', '--id', page.id, '--limit', '512'];
      if (page.section !== null) {
        args.push('--section', page.section);
      }
      const read = await client.run(home, args);
      expect(read.code, `${page.kind} ${page.id}#${page.section ?? ''}: ${read.stderr}`).toBe(0);
      expect(read.stdout.length, page.id).toBeGreaterThan(0);
    }
  });

  test('docs reads the packed manual: index, search and read', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    const index = await client.run(home, ['docs']);
    expect(index.code, index.stderr).toBe(0);
    expect(index.stdout).toContain('Help Center');
    expect(index.stdout).toContain('Documents');

    const search = await client.run(home, ['docs', 'search', '--query', 'catalog']);
    expect(search.code, search.stderr).toBe(0);
    expect(search.stdout).toContain('Help Center search');

    // The page is the one this repository ships, read back through the server.
    const read = await client.run(home, ['docs', 'read', '--id', 'manual/zh/developer/http/interface.md']);
    expect(read.code, read.stderr).toBe(0);
    expect(read.stdout).toContain('服务端协议版本');
    const english = await client.run(home, ['docs', 'read', '--id', 'manual/en/developer/http/interface.md']);
    expect(english.code, english.stderr).toBe(0);
    expect(english.stdout).toContain('The server protocol version');

    const document = jsonOf(await client.run(home, ['docs', '--json']));
    expect(Array.isArray(document.documents)).toBe(true);
    expect(document.manuals_packed).toBe(true);
  });
});
