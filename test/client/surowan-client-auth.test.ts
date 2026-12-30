/**
 * The credential half of `surowan-client`, end to end: login, `doctor`, the
 * paired-client flow and the two refusals that decide whether a request is worth
 * making at all.
 */

import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import {
  CLIENT_E2E_REQUIRED,
  clientHarness,
  errorOf,
  goAvailable,
  installClientHooks,
  jsonOf,
  startVersionServer,
} from './surowan-client-harness.ts';

const go = goAvailable();

installClientHooks();

describe.skipIf(!go && !CLIENT_E2E_REQUIRED)('surowan-client credentials', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    await clientHarness();
  }, 300_000);

  test('login saves a key and doctor reports the credential, mode and protocol version', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const saved = await client.run(
      home,
      ['login', '--endpoint', client.baseUrl, '--api-key-stdin'],
      `${client.allKey}\n`,
    );
    expect(saved.code, saved.stderr).toBe(0);
    expect(saved.stdout).toContain('API key saved');

    const human = await client.run(home, ['doctor']);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain('server protocol version 1');
    expect(human.stdout).toContain('api_key');
    expect(human.stdout).toContain('mode all');
    expect(human.stdout).not.toContain(client.allKey);

    const document = jsonOf(await client.run(home, ['doctor', '--json']));
    expect(document).toMatchObject({
      status: 'ok',
      credential: 'api_key',
      mode: 'all',
      server_protocol_version: 1,
      credential_sources: { endpoint: 'file', credential: 'file' },
    });
  });

  test('login refuses a key on stdin combined with --api-key', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const refused = await client.run(
      home,
      ['login', '--endpoint', 'https://surowan.example', '--api-key', 'pwk_x', '--api-key-stdin'],
      'pwk_y\n',
    );
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('conflicting_key_input');
  });

  test('auth init, pair, status and doctor walk the paired-client flow', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const initialised = await client.run(home, ['auth', 'init', '--json']);
    expect(initialised.code, initialised.stderr).toBe(0);
    const identity = jsonOf(initialised);
    expect(identity.created).toBe(true);
    expect(String(identity.fingerprint)).toMatch(/^SHA256:[A-Za-z0-9_-]{43}$/);
    expect(identity.public_key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The private half is never printed.
    expect(initialised.stdout).not.toContain('PRIVATE KEY');

    const code = await client.createPairingCode();
    const paired = await client.run(home, ['auth', 'pair', '--endpoint', client.baseUrl, '--code', code, '--json']);
    expect(paired.code, paired.stderr).toBe(0);
    const claimed = jsonOf(paired);
    expect(claimed).toMatchObject({ status: 'paired', mode: 'all', name: 'surowan-client-e2e' });
    expect(String(claimed.client_id)).toMatch(/^[1-9][0-9]*$/);
    expect(String(claimed.instance_id)).toMatch(/^ins_[A-Za-z0-9_-]{22}$/);
    expect(paired.stdout).not.toContain(code);

    // A second pair without --force is refused rather than silently replacing it.
    const again = await client.createPairingCode();
    const refused = await client.run(home, ['auth', 'pair', '--endpoint', client.baseUrl, '--code', again]);
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('already_configured');

    const status = await client.run(home, ['auth', 'status', '--json']);
    expect(status.code, status.stderr).toBe(0);
    expect(jsonOf(status)).toMatchObject({ status: 'ok', credential: 'client_signature', mode: 'all' });

    // Every request after the claim is signed, and the server accepts it.
    const doctor = await client.run(home, ['doctor']);
    expect(doctor.code, doctor.stderr).toBe(0);
    expect(doctor.stdout).toContain('client_signature');

    const loggedOut = await client.run(home, ['auth', 'logout', '--json']);
    expect(loggedOut.code, loggedOut.stderr).toBe(0);
    expect(jsonOf(loggedOut)).toMatchObject({ status: 'logged_out', removed_credentials: true, removed_key: true });
    const after = await client.run(home, ['auth', 'status', '--json']);
    expect(jsonOf(after)).toMatchObject({ status: 'not_configured', key_file_present: false });
  });

  test('auth pair refuses a code that is not a pairing code', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const refused = await client.run(home, ['auth', 'pair', '--endpoint', client.baseUrl, '--code', 'nope']);
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('invalid_pairing_code');
  });

  test('version prints the client and the protocol versions it speaks', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const human = await client.run(home, ['version']);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain('surowan-client');
    expect(human.stdout).toContain('server protocol versions 1');
    expect(jsonOf(await client.run(home, ['version', '--json'])).server_protocol_versions).toEqual([1]);
  });

  test('a usage error exits 2 and never prints a credential', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const refused = await client.run(home, ['exec', 'fetch', '/api/overview', '--api-key', 'pwk_secret']);
    expect(refused.code).toBe(2);
    expect(refused.stderr).not.toContain('pwk_secret');
    expect(errorOf(refused).error).toBe('invalid_method');
  });

  test('the client refuses a plaintext endpoint off loopback', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const refused = await client.run(home, ['--endpoint', 'http://surowan.example', '--api-key', 'pwk_x', 'doctor']);
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('insecure_endpoint');
  });

  test('a plaintext endpoint on loopback is accepted', async () => {
    const client = await clientHarness();
    const home = await client.home();
    await mkdir(join(home, 'config'), { recursive: true });
    // Loopback is the one plaintext endpoint allowed, so this reaches the network
    // and fails there rather than at the endpoint check.
    const unreachable = await client.run(home, ['--endpoint', 'http://127.0.0.1:1', '--api-key', 'pwk_x', 'doctor']);
    expect(unreachable.code).toBe(1);
    expect(errorOf(unreachable).error).toBe('network_error');
  });

  test('a server protocol version the client does not know stops it, and says which way', async () => {
    const client = await clientHarness();
    const newer = await startVersionServer('9');
    try {
      const result = await client.run(await client.home(), [
        '--endpoint',
        newer.url,
        '--api-key',
        'pwk_test',
        'exec',
        'get',
        '/api/overview',
      ]);
      expect(result.code).toBe(1);
      expect(errorOf(result).error).toBe('server_protocol_newer');
      expect(String(errorOf(result).message)).toContain('github.com/tuuject/surowan/releases');
    } finally {
      await newer.close();
    }
    // A server that reports nothing is too old, and the client does not offer to
    // upgrade itself for it.
    const silent = await startVersionServer(undefined);
    try {
      const refused = await client.run(await client.home(), [
        '--endpoint',
        silent.url,
        '--api-key',
        'pwk_test',
        'exec',
        'get',
        '/api/overview',
      ]);
      expect(refused.code).toBe(1);
      expect(errorOf(refused).error).toBe('server_protocol_missing');
      expect(String(errorOf(refused).message)).not.toContain('releases');
    } finally {
      await silent.close();
    }
  });

  /**
   * The claim spends a one-time code and leaves a client row on the server, so
   * the protocol version has to be known before it is sent. A server that
   * reports none fails the pairing without burning the code.
   */
  test('auth pair checks the protocol version before spending the code', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const code = await client.createPairingCode();
    const silent = await startVersionServer(undefined);
    try {
      const refused = await client.run(home, ['auth', 'pair', '--endpoint', silent.url, '--code', code]);
      expect(refused.code).toBe(1);
      expect(errorOf(refused).error).toBe('server_protocol_missing');
    } finally {
      await silent.close();
    }
    // The code is still live: the refused claim never reached the server.
    const paired = await client.run(home, ['auth', 'pair', '--endpoint', client.baseUrl, '--code', code, '--json']);
    expect(paired.code, paired.stderr).toBe(0);
    expect(jsonOf(paired).status).toBe('paired');
  });

  /**
   * The same for the destination: a symlink at the credentials path is refused
   * before the claim, so a one-time code is not spent writing through one.
   */
  test('auth pair checks the destination before spending the code', async () => {
    const client = await clientHarness();
    const home = await client.home();
    const code = await client.createPairingCode();
    const directory = join(home, 'config', 'surowan-client');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const target = join(home, 'elsewhere.json');
    await writeFile(target, '{}');
    await symlink(target, join(directory, 'credentials.json'));

    const refused = await client.run(home, ['auth', 'pair', '--endpoint', client.baseUrl, '--code', code, '--force']);
    expect(refused.code).toBe(2);
    expect(errorOf(refused).error).toBe('invalid_credentials');
    expect(refused.stderr).not.toContain(code);

    // The code survived, so a clean destination can still claim it.
    const clean = await client.home();
    const paired = await client.run(clean, ['auth', 'pair', '--endpoint', client.baseUrl, '--code', code, '--json']);
    expect(paired.code, paired.stderr).toBe(0);
    expect(jsonOf(paired).status).toBe('paired');
  });
});
