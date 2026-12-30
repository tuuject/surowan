/**
 * `exec` against a real Admin server: the read-only path with and without a
 * display form, and every refusal the catalog can declare.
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
  pairedHome,
} from './surowan-client-harness.ts';

const go = goAvailable();

installClientHooks();

describe.skipIf(!go && !CLIENT_E2E_REQUIRED)('surowan-client exec', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    await clientHarness();
  }, 300_000);

  test('exec shows a read-only route to a human, and its raw JSON on request', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    const human = await client.run(home, ['exec', 'get', '/api/overview']);
    expect(human.code, human.stderr).toBe(0);
    // A route with a display declaration is shown as blocks, not as JSON.
    expect(human.stdout.trimStart().startsWith('{')).toBe(false);
    expect(human.stdout.length).toBeGreaterThan(20);
    expect(human.stdout).not.toContain(client.allKey);

    const raw = await client.run(home, ['exec', 'get', '/api/overview', '--json']);
    expect(raw.code, raw.stderr).toBe(0);
    expect(Object.keys(jsonOf(raw)).length).toBeGreaterThan(0);
    expect(raw.stdout).not.toContain(client.allKey);
  });

  test('exec refuses a destructive command without --yes, and runs it with one', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    const refused = await client.run(home, ['exec', 'post', '/api/cancel-ongoing-sessions']);
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('confirmation_required');
    expect(String(errorOf(refused).message)).toContain('destructive');

    // A dry run needs no confirmation and sends nothing.
    const dryRun = await client.run(home, ['exec', 'post', '/api/cancel-ongoing-sessions', '--dry-run']);
    expect(dryRun.code, dryRun.stderr).toBe(0);
    expect(dryRun.stdout).toContain('POST /api/cancel-ongoing-sessions');

    const confirmed = await client.run(home, ['exec', 'post', '/api/cancel-ongoing-sessions', '--yes', '--json']);
    expect(confirmed.code, confirmed.stderr).toBe(0);
  });

  test('exec reads the config revision itself before a write that needs one', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    // `PATCH /api/telegram` needs `If-Match`; the catalog marks the read as
    // automatic, so the client performs it. The server would answer
    // `400 revision_required` without it.
    const written = await client.run(home, [
      'exec',
      'patch',
      '/api/telegram',
      '--set-json',
      'process_bot_messages=true',
    ]);
    expect(written.code, written.stderr).toBe(0);
    expect(jsonOf(written)).toBeTruthy();
  });

  test('exec refuses a write whose revision only the caller knows', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    const refused = await client.run(home, ['exec', 'put', '/api/prompts/global', '--set', 'prompt=hello']);
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('if_match_required');
    // The catalog's own hint is handed back, so the caller knows what to read.
    expect(String(errorOf(refused).message)).toContain('source=file');
  });

  test('exec refuses a route a read-only credential cannot run', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.readKey);

    const refused = await client.run(home, [
      'exec',
      'patch',
      '/api/telegram',
      '--set-json',
      'process_bot_messages=true',
    ]);
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('forbidden');
    expect(String(errorOf(refused).message)).toContain('write');
  });

  /**
   * A path the caller wrote with an escape, a space or a non-ASCII value has to
   * reach the server as it was written: the catalog query, the signed target and
   * the request line are all the same path. Each answer is the business error for
   * a model that is not configured, naming the value the server decoded — never a
   * route that could not be found, and never an authentication failure.
   */
  test('exec keeps an escaped, spaced and non-ascii path on the wire', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    for (const value of ['a%2Fb', 'a b', '词条', 'a%20b', 'a|b']) {
      const result = await client.run(home, ['exec', 'delete', `/api/providers/agent/models/${value}`, '--yes']);
      expect(result.code, `${value}: ${result.stderr}`).toBe(1);
      const document = errorOf(result);
      expect(document.error, `${value}: ${result.stderr}`).toBe('model_not_found');
      expect(String(document.message), value).toContain(decodeURIComponent(value));
    }
  });

  /** The same paths with a signed credential: the signature covers the escaped path. */
  test('a paired client signs an escaped, spaced and non-ascii path', async () => {
    const client = await clientHarness();
    const home = await pairedHome(client);

    for (const value of ['a%2Fb', 'a b', '词条', 'a%20b', 'a|b']) {
      const result = await client.run(home, ['exec', 'delete', `/api/providers/agent/models/${value}`, '--yes']);
      expect(result.code, `${value}: ${result.stderr}`).toBe(1);
      const document = errorOf(result);
      expect(document.error, `${value}: ${result.stderr}`).toBe('model_not_found');
      expect(String(document.message), value).toContain(decodeURIComponent(value));
    }
  });

  /** A dot segment would be resolved before routing, so it is refused locally. */
  test('exec refuses a path whose segments the server would resolve', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    for (const value of [
      '/api/providers/agent/models/..',
      '/api/providers/agent/models/.',
      '/api/x//y',
      '/api/providers/agent/models/%2e%2e',
    ]) {
      const result = await client.run(home, ['exec', 'delete', value, '--yes']);
      expect(result.code, value).toBe(2);
      expect(errorOf(result).error, value).toBe('invalid_path');
    }
  });

  test('exec points an unknown route at help search', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await loginWithKey(client, home, client.allKey);

    const refused = await client.run(home, ['exec', 'get', '/api/nothing-here']);
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('unknown_route');
    expect(String(errorOf(refused).message)).toContain('help search');
  });
});
