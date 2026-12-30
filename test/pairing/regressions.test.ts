/**
 * Pairing behaviour that belongs to the server, not to any client.
 *
 * These three used to live in a file whose other tests exercised the retired
 * `surowan-utils` CLI. They assert server-side behaviour — the server CLI
 * refusing to touch a database it did not create, the hint it prints for a
 * paired client, and its refusal to bind a ticket to a non-canonical public key —
 * so they stay here, driving the server CLI and the Admin API directly.
 */
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { testConfigJsonc, writeTestConfig } from '../helpers.ts';
import {
  claimPairing,
  countRows,
  installPairingHooks,
  json,
  makeScratchDirectory,
  newIdentity,
  pairingFixture,
  parseCliDocument,
  runServerCli,
} from './fixtures.ts';

installPairingHooks();

test('a non-canonical key spelling is refused everywhere', async () => {
  const fixture = await pairingFixture();
  try {
    const identity = newIdentity();
    const canonical = identity.publicKey;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = canonical.length - 1;
    const nonCanonical = `${canonical.slice(0, last)}${alphabet.charAt(alphabet.indexOf(canonical.charAt(last)) | 1 || 0)}`;
    expect(nonCanonical).not.toBe(canonical);
    expect(nonCanonical).toHaveLength(43);

    // The server CLI refuses to bind any ticket to it.
    const ticket = await runServerCli(fixture.configPath, [
      'pairing',
      'create',
      '--name',
      'non-canonical',
      '--mode',
      'read',
      '--public-key',
      nonCanonical,
    ]);
    expect(ticket.code).toBe(1);
    expect(JSON.parse(ticket.stderr)).toMatchObject({ status: 'error' });
    expect(countRows(fixture.store, 'admin_pairings')).toBe(0);

    // A claim body with the non-canonical spelling is rejected as invalid, and
    // the ticket survives for the canonical key.
    const created = await runServerCli(fixture.configPath, [
      'pairing',
      'create',
      '--name',
      'canonical',
      '--mode',
      'read_write',
    ]);
    const code = String(parseCliDocument(created).code);
    const bad = await claimPairing(fixture.baseUrl, {
      code,
      identity: { ...identity, publicKey: nonCanonical },
    });
    expect(bad.status).toBe(400);
    expect(await json(bad)).toMatchObject({ error: 'invalid_body' });
    expect(countRows(fixture.store, 'admin_clients')).toBe(0);

    const good = await claimPairing(fixture.baseUrl, { code, identity });
    expect(good.status).toBe(201);
    expect(countRows(fixture.store, 'admin_clients')).toBe(1);
  } finally {
    await fixture.close();
  }
}, 60_000);

test('the server CLI starts nothing when the database file does not exist', async () => {
  const directory = await makeScratchDirectory('surowan-no-database-');
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(directory, configPath, testConfigJsonc(directory));
  const database = join(directory, 'surowan.sqlite');
  for (const args of [
    ['pairing', 'list'],
    ['clients', 'list'],
  ]) {
    const result = await runServerCli(configPath, args);
    expect(result.code, args.join(' ')).toBe(1);
    const error = JSON.parse(result.stderr);
    expect(error.status).toBe('error');
    expect(error.error).toContain('start (or restart) `serve`');
    // The CLI must not leave an empty database behind: `serve` would treat it
    // as an existing one and skip (or misread) its first migration.
    await expect(access(database)).rejects.toThrow();
  }
}, 60_000);

test('pairing create hints at the loopback tunnel or the public URL', async () => {
  // Bind on all interfaces but keep the hint loopback: the config host is not
  // a URL a client may use for plaintext HTTP.
  const loopback = await pairingFixture({ bindHost: '0.0.0.0' });
  try {
    const created = await runServerCli(loopback.configPath, [
      'pairing',
      'create',
      '--name',
      'tunnel',
      '--mode',
      'read',
    ]);
    const document = parseCliDocument(created);
    expect(document.next).toContain('--endpoint http://127.0.0.1:8899/');
    expect(document.admin).toMatchObject({ host: '0.0.0.0', port: 8899, public_url: null });
  } finally {
    await loopback.close();
  }

  const publicUrl = 'https://panel.example.com/';
  const exposed = await pairingFixture({ publicUrl });
  try {
    const created = await runServerCli(exposed.configPath, ['pairing', 'create', '--name', 'public', '--mode', 'read']);
    const document = parseCliDocument(created);
    expect(document.next).toContain(`--endpoint ${publicUrl}`);
    expect(document.admin).toMatchObject({ public_url: publicUrl });
  } finally {
    await exposed.close();
  }
}, 60_000);
