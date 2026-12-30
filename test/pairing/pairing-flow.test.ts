import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { dictionaryEntries } from '../../src/store/schema/index.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { testConfigJsonc, writeTestConfig } from '../helpers.ts';
import {
  appStateValue,
  claimPairing,
  clientRow,
  countRows,
  installPairingHooks,
  json,
  newIdentity,
  pairingFixture,
  pairingProof,
  pairingRow,
  parseCliDocument,
  runServerCli,
  sendSigned,
} from './fixtures.ts';

installPairingHooks();

type Fixture = Awaited<ReturnType<typeof pairingFixture>>;

/** Creates a ticket through the real server CLI while `serve` is listening. */
async function createCode(fixture: Fixture, extra: readonly string[] = []): Promise<Record<string, unknown>> {
  const created = await runServerCli(fixture.configPath, [
    'pairing',
    'create',
    '--name',
    'coding-agent',
    '--mode',
    'read_write',
    ...extra,
  ]);
  expect(created.code, created.stderr).toBe(0);
  return parseCliDocument(created);
}

/** Claims a code directly, for tests that do not need the client CLI. */
async function claimDirect(fixture: Fixture, code: string, identity = newIdentity()): Promise<Response> {
  return await fetch(`${fixture.baseUrl}/api/pairing/claim`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, public_key: identity.publicKey, proof: pairingProof(code, identity) }),
  });
}

test('a pairing code creates a read_write client that signs its requests', async () => {
  const fixture = await pairingFixture();
  try {
    const created = await createCode(fixture);
    const code = created.code;
    const instanceId = created.instance_id;
    if (typeof code !== 'string' || typeof instanceId !== 'string') {
      throw new Error('pairing create did not print a code and instance id');
    }
    expect(code).toMatch(/^pwp_[A-Za-z0-9_-]{32}$/);
    expect(instanceId).toMatch(/^ins_[A-Za-z0-9_-]{22}$/);
    expect(created).toMatchObject({
      status: 'ok',
      pairing: {
        name: 'coding-agent',
        mode: 'read_write',
        permissions: { read_all: true, write_all: true, execute_paid_operations: false },
        public_key_fingerprint: null,
      },
      admin: { host: '127.0.0.1', port: 8899, public_url: null },
    });
    expect(created.next).toContain('surowan-client auth pair');
    // The stored ticket is the digest, never the code.
    expect(appStateValue(fixture.store, 'admin_instance_id')).toBe(instanceId);
    const pairing = fixture.store.db.prepare<[], { code_hash: string }>('SELECT code_hash FROM admin_pairings').get();
    expect(pairing?.code_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(pairing?.code_hash).not.toContain(code);

    const identity = newIdentity();
    const claimed = await claimPairing(fixture.baseUrl, { code, identity });
    expect(claimed.status, await claimed.clone().text()).toBe(201);
    const document = await json(claimed);
    expect(document).toMatchObject({
      instance_id: instanceId,
      client: {
        name: 'coding-agent',
        mode: 'read_write',
        permissions: { read_all: true, write_all: true, execute_paid_operations: false },
      },
    });
    const client = document.client as { readonly id: string; readonly fingerprint: string };
    expect(client.fingerprint).toMatch(/^SHA256:[A-Za-z0-9_-]{43}$/);
    expect(client.id).toMatch(/^[1-9][0-9]*$/);
    const clientId = client.id;

    const row = clientRow(fixture.store, clientId);
    expect(row).toMatchObject({ name: 'coding-agent', revoked_at: null, fingerprint: client.fingerprint });
    const consumed = pairingRow(fixture.store, String((created.pairing as { id: string }).id));
    expect(consumed?.consumed_at).toEqual(expect.any(String));
    expect(consumed?.client_id?.toString()).toBe(clientId);

    const signed = (method: string, target: string, body?: string) =>
      sendSigned(fixture.baseUrl, {
        clientId,
        instanceId,
        privateKey: identity.privateKey,
        method,
        target,
        ...(body === undefined ? {} : { body }),
      });

    // A read route and a real write route both succeed for the paired client.
    const list = await signed('GET', '/api/invocations?limit=1');
    expect(list.status, await list.clone().text()).toBe(200);
    const write = await signed(
      'POST',
      '/api/dictionary',
      JSON.stringify({
        term: 'paired-client',
        definition: 'A client that signs its requests.',
        aliases: [],
        scope: 'global',
        chat_id: null,
        enabled: true,
      }),
    );
    expect(write.status, await write.clone().text()).toBe(200);
    expect(fixture.store.orm.select().from(dictionaryEntries).all()).toHaveLength(1);

    // A paid route stays out of reach for a write-only grant.
    const replay = await signed('POST', '/api/invocations/1/replay', '{}');
    expect(replay.status).toBe(403);
    expect(await json(replay)).toMatchObject({ error: 'forbidden' });
  } finally {
    await fixture.close();
  }
}, 60_000);

test('a pre-bound ticket only accepts the key it was created for', async () => {
  const fixture = await pairingFixture();
  try {
    const identity = newIdentity();
    const fingerprint = createHash('sha256').update(Buffer.from(identity.publicKey, 'base64url')).digest('base64url');
    const created = await createCode(fixture, ['--public-key', identity.publicKey, '--ttl-seconds', '120']);
    const code = created.code;
    if (typeof code !== 'string') {
      throw new Error('pairing create did not print a code');
    }
    expect((created.pairing as { public_key_fingerprint: string }).public_key_fingerprint).toBe(
      `SHA256:${fingerprint}`,
    );

    const claimed = await claimPairing(fixture.baseUrl, { code, identity });
    expect(claimed.status, await claimed.clone().text()).toBe(201);
    expect(countRows(fixture.store, 'admin_clients')).toBe(1);
  } finally {
    await fixture.close();
  }
}, 60_000);

test('an API key identity response keeps its shape and gains kind', async () => {
  const fixture = await pairingFixture();
  try {
    await createAdminAccount(fixture.store.orm, { username: 'owner', password: 'correct-horse-battery' });
    const setup = await fetch(`${fixture.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'correct-horse-battery' }),
    });
    expect(setup.status).toBe(200);
    const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const createdResponse = await fetch(`${fixture.baseUrl}/api/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'bearer-key', mode: 'read' }),
    });
    expect(createdResponse.status).toBe(200);
    const created = await json(createdResponse);
    const key = created.key;
    const item = created.item;
    if (typeof key !== 'string' || typeof item !== 'object' || item === null) {
      throw new Error('key creation did not return a plaintext key and item');
    }
    const identity = await fetch(`${fixture.baseUrl}/api/key`, { headers: { authorization: `Bearer ${key}` } });
    expect(identity.status).toBe(200);
    expect(await json(identity)).toEqual({
      id: (item as { id: string }).id,
      name: 'bearer-key',
      mode: 'read',
      permissions: { read_all: true, write_all: false, execute_paid_operations: false },
      kind: 'api_key',
    });
  } finally {
    await fixture.close();
  }
}, 60_000);

test('clients list and revoke act on the stored identity', async () => {
  const fixture = await pairingFixture();
  try {
    const created = await createCode(fixture);
    const identity = newIdentity();
    const claimed = await claimPairing(fixture.baseUrl, { code: String(created.code), identity });
    expect(claimed.status, await claimed.clone().text()).toBe(201);
    const claimDocument = await json(claimed);
    const clientId = String((claimDocument.client as { readonly id: string }).id);
    expect(clientRow(fixture.store, clientId)?.last_used_at).toBeNull();

    // One signed read records usage.
    const list = await sendSigned(fixture.baseUrl, {
      clientId,
      instanceId: String(created.instance_id),
      privateKey: identity.privateKey,
      method: 'GET',
      target: '/api/invocations?limit=1',
    });
    expect(list.status, await list.clone().text()).toBe(200);
    const listed = await runServerCli(fixture.configPath, ['clients', 'list']);
    const document = parseCliDocument(listed);
    expect(document.status).toBe('ok');
    const items = document.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: clientId,
      name: 'coding-agent',
      revoked_at: null,
      mode: 'read_write',
      permissions: { read_all: true, write_all: true, execute_paid_operations: false },
    });
    expect(items[0]?.last_used_at).toEqual(expect.any(String));
    expect(items[0]?.fingerprint).toBe(clientRow(fixture.store, clientId)?.fingerprint);

    const revoke = await runServerCli(fixture.configPath, ['clients', 'revoke', clientId]);
    expect(revoke.code, revoke.stderr).toBe(0);
    expect(parseCliDocument(revoke)).toMatchObject({ status: 'ok' });
    expect(clientRow(fixture.store, clientId)?.revoked_at).toEqual(expect.any(String));

    // Revocation takes effect on the very next request.
    const doctor = await sendSigned(fixture.baseUrl, {
      clientId,
      instanceId: String(created.instance_id),
      privateKey: identity.privateKey,
      method: 'GET',
      target: '/api/key',
    });
    expect(doctor.status).toBe(401);
    expect(await json(doctor)).toMatchObject({ error: 'unauthenticated' });

    // Revoking twice is an error, not a no-op, and the row survives as audit.
    const second = await runServerCli(fixture.configPath, ['clients', 'revoke', clientId]);
    expect(second.code).toBe(1);
    expect(JSON.parse(second.stderr)).toMatchObject({ status: 'error' });
    expect(countRows(fixture.store, 'admin_clients')).toBe(1);
  } finally {
    await fixture.close();
  }
}, 60_000);

test('pairing list shows pending tickets only and cancel invalidates a code', async () => {
  const fixture = await pairingFixture();
  try {
    const first = await createCode(fixture);
    const second = await createCode(fixture);
    expect((await claimDirect(fixture, String(first.code))).status).toBe(201);

    const listed = await runServerCli(fixture.configPath, ['pairing', 'list']);
    const document = parseCliDocument(listed);
    const items = document.items as Array<Record<string, unknown>>;
    expect(items.map((item) => item.id)).toEqual([(second.pairing as { id: string }).id]);
    expect(listed.stdout).not.toContain(String(second.code));
    expect(listed.stdout).not.toContain(String(first.code));
    expect(items[0]).toMatchObject({ name: 'coding-agent', mode: 'read_write' });

    const pairingId = String((second.pairing as { id: string }).id);
    const canceled = await runServerCli(fixture.configPath, ['pairing', 'cancel', pairingId]);
    expect(canceled.code, canceled.stderr).toBe(0);
    expect(pairingRow(fixture.store, pairingId)?.canceled_at).toEqual(expect.any(String));
    const afterCancel = parseCliDocument(await runServerCli(fixture.configPath, ['pairing', 'list']));
    expect(afterCancel.items as unknown[]).toHaveLength(0);

    const rejected = await claimDirect(fixture, String(second.code));
    expect(rejected.status).toBe(400);
    expect(await json(rejected)).toMatchObject({ error: 'pairing_code_invalid' });

    // Cancelling twice, an unknown id or a malformed id all fail.
    for (const target of [pairingId, '999999', 'not-an-id']) {
      const again = await runServerCli(fixture.configPath, ['pairing', 'cancel', target]);
      expect(again.code, target).toBe(1);
    }
  } finally {
    await fixture.close();
  }
}, 60_000);

test('the server CLI asks for serve before using a data directory without the schema', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-pairing-empty-'));
  try {
    const configPath = join(directory, 'config.jsonc');
    await writeTestConfig(directory, configPath, testConfigJsonc(directory));
    const result = await runServerCli(configPath, ['pairing', 'list']);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).error).toContain('migration 059');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

test('pairing create validates its flags before touching the database', async () => {
  const fixture = await pairingFixture();
  try {
    for (const args of [
      ['pairing', 'create', '--name', 'agent'],
      ['pairing', 'create', '--name', 'agent', '--mode', 'superuser'],
      ['pairing', 'create', '--mode', 'read'],
      ['pairing', 'create', '--name', 'agent', '--mode', 'read', '--ttl-seconds', '30'],
      ['pairing', 'create', '--name', 'agent', '--mode', 'read', '--public-key', 'nope'],
      ['pairing', 'list', '--name', 'agent'],
      ['clients', 'revoke'],
    ]) {
      const result = await runServerCli(fixture.configPath, args);
      expect(result.code, args.join(' ')).toBe(1);
      expect(JSON.parse(result.stderr), args.join(' ')).toMatchObject({ status: 'error' });
    }
    expect(countRows(fixture.store, 'admin_pairings')).toBe(0);
  } finally {
    await fixture.close();
  }
}, 60_000);
