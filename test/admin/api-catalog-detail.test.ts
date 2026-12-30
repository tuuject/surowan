/**
 * The detail view of the API catalog: what a thin client learns about one route
 * before it writes a request. The listing, search and permission tests live in
 * `api-catalog.test.ts`, and the documentation pointers in
 * `api-catalog-pointers.test.ts`.
 */
import { ADMIN_SURFACE_SPECS, findSurfaceSpec, findSurfaceSpecs } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import { CATALOG_CONTRACT_VERSION } from '../../src/ingress/admin/catalog/index.ts';
import { readJson, showPath } from './api-catalog-support.ts';
import { auth, fixture, request } from './inspection-fixtures.ts';

test('detail accepts a template path and a filled path and reports every command of a route', async () => {
  const { server, key } = await fixture();
  const open = async (method: string, path: string) =>
    await server.handle(request(showPath(method, path), { headers: auth(key) }));

  const template = await readJson(await open('GET', '/api/invocations/:id'));
  expect(template.contract_version).toBe(CATALOG_CONTRACT_VERSION);
  expect(template.commands).toHaveLength(1);
  expect(template.commands[0]).toMatchObject({
    command: 'invocation show',
    method: 'GET',
    path: '/api/invocations/:id',
    access: 'read',
    allowed: true,
    positional: [{ name: 'id', kind: 'decimal', values: null, optional: false }],
  });

  for (const path of ['/api/invocations/42', 'invocations/42', '/api/invocations/42?limit=1']) {
    const filled = await readJson(await open('GET', path));
    expect(
      filled.commands.map((entry: { command: string }) => entry.command),
      path,
    ).toEqual(['invocation show']);
  }

  // Two commands share one method and path: both are reported, in table order.
  const telegram = await readJson(await open('PUT', '/api/telegram'));
  expect(telegram.commands.map((entry: { command: string }) => entry.command)).toEqual([
    'telegram token',
    'telegram token clear',
  ]);
  const token = telegram.commands[0];
  expect(token.body).toEqual({ kind: 'required', file_field: null, fixed: null });
  expect(token.confirm).toBeNull();
  const clear = telegram.commands[1];
  expect(clear.body).toEqual({ kind: 'required', file_field: null, fixed: { token: null } });
  expect(clear.confirm).toBe('destructive');
  expect(clear.revision).toBe('config');
  // A raw HTTP write never reads the revision for its caller: the detail says so,
  // and names the read that produces the value.
  expect(clear.revision_detail).toMatchObject({
    kind: 'config',
    header: 'If-Match',
    value_field: 'revision',
    reads: [{ method: 'GET', path: '/api/providers', query: [], fields: ['revision'] }],
  });
  expect(clear.revision_detail).toMatchObject({ automatic: true, value_field: 'revision' });
  expect(clear.revision_detail?.hint).toContain('400 revision_required');

  // The catalog agrees with the surface matcher the gate uses.
  expect(findSurfaceSpecs('GET', ['invocations', '42']).map((match) => match.spec.command)).toEqual([
    'invocation show',
  ]);
  expect(findSurfaceSpec('PUT', ['telegram'])?.spec.command).toBe('telegram token');
});

test('detail describes query parameters, whole-text bodies and enums', async () => {
  const { server, key } = await fixture();
  const detail = async (method: string, path: string) =>
    (await readJson(await server.handle(request(showPath(method, path), { headers: auth(key) })))).commands[0];

  const invocation = await detail('GET', '/api/invocations');
  expect(invocation.query.map((entry: { key: string }) => entry.key)).toEqual([
    'chat',
    'state',
    'host',
    'model',
    'search',
    'at',
    'from',
    'to',
    'limit',
    'offset',
    'as_of',
  ]);
  expect(invocation.query.every((entry: { description: string }) => entry.description.length > 0)).toBe(true);
  expect(invocation.body).toEqual({ kind: 'none', file_field: null, fixed: null });

  // The prompt editor takes one whole text field, and its revision is the prompt's own hash.
  const prompt = await detail('PUT', '/api/prompts/global');
  expect(prompt).toMatchObject({
    command: 'prompt save',
    body: { kind: 'required', file_field: 'prompt', fixed: null },
    revision: 'prompt',
    revision_detail: { kind: 'prompt' },
  });
  expect(prompt.positional.find((entry: { kind: string }) => entry.kind === 'enum')).toMatchObject({
    name: 'scope',
    values: ['global', 'group'],
    optional: false,
  });
  // `body: 'optional'` is the CLI's rule (it sends `{}`); the HTTP handler parses
  // a body unconditionally, so the catalog reports what an HTTP caller needs.
  const restore = await detail('POST', '/api/prompts/versions/1/restore');
  expect(restore.body).toEqual({ kind: 'required', file_field: null, fixed: null });
  // A prompt revision is not automatic: the read depends on which prompt the
  // caller is writing, so the catalog explains the steps and leaves `reads`
  // empty instead of printing a half-specified request with placeholders.
  expect(restore.revision_detail).toMatchObject({
    kind: 'prompt',
    automatic: false,
    value_field: 'content_hash',
    reads: [],
  });
  expect(restore.revision_detail?.hint).toContain('GET /api/prompts/versions/<id>');
  expect(restore.revision_detail?.hint).toContain('nothing for global');
  expect(JSON.stringify(restore.revision_detail)).not.toContain('<the version chat_id>');

  const save = await detail('PUT', '/api/prompts/global');
  expect(save.revision_detail).toMatchObject({ kind: 'prompt', automatic: false, reads: [] });
  // `source=file` is the part that would silently 409 on the default view.
  expect(save.revision_detail?.hint).toContain('?source=file');
  expect(save.revision_detail?.hint).toContain('no `chat`');

  // Only a config revision is a static read a client can perform by itself.
  const config = await detail('PATCH', '/api/chats/1');
  expect(config.revision_detail).toMatchObject({
    kind: 'config',
    automatic: true,
    value_field: 'revision',
    reads: [{ method: 'GET', path: '/api/providers', query: [], fields: ['revision'] }],
  });

  // Every enum positional in the surface carries its values into the catalog.
  for (const spec of ADMIN_SURFACE_SPECS) {
    for (const arg of spec.positional ?? []) {
      if (arg.kind !== 'enum') {
        continue;
      }
      const view = (await detail(spec.method, `/api/${spec.path}`)).positional.find(
        (entry: { name: string }) => entry.name === arg.name,
      );
      expect(view?.values, `${spec.command}: ${arg.name}`).toEqual([...arg.values!]);
    }
  }

  // The fixture's key is read-only, so a write+paid route is listed but refused.
  const resume = await detail('POST', '/api/invocations/1/resume');
  expect(resume).toMatchObject({ access: 'write+paid', confirm: 'paid', allowed: false });
  expect(resume.revision_detail).toBeNull();

  // The body fields another route clears behind a confirmation are named, so a
  // thin client can reproduce that gate instead of guessing.
  const update = await detail('PATCH', '/api/telegram');
  expect(update.null_cleared_by).toEqual([
    { field: 'token', command: 'telegram token clear', method: 'PUT', path: '/api/telegram' },
  ]);
});

test('detail refuses a bad request and reports an unmatched path as an empty list', async () => {
  const { server, key } = await fixture();
  const open = async (query: string) =>
    await server.handle(request(`/api/catalog/command?${query}`, { headers: auth(key) }));
  expect((await open('method=FETCH&path=/api/overview')).status).toBe(400);
  expect((await open('path=/api/overview')).status).toBe(400);
  expect((await open('method=GET')).status).toBe(400);
  const none = await readJson(await open('method=GET&path=/api/does-not-exist'));
  expect(none).toMatchObject({ contract_version: CATALOG_CONTRACT_VERSION, commands: [] });
});

test('a filled path resolves the winning pattern and validates its positionals', async () => {
  const { server, key } = await fixture();
  const show = async (method: string, path: string) =>
    (await readJson(await server.handle(request(showPath(method, path), { headers: auth(key) })))).commands;
  // The literal route wins over the `:id` row that also matches these segments.
  expect(
    (await show('GET', '/api/recurring-alarms/targets')).map((entry: { command: string }) => entry.command),
  ).toEqual(['recurring-alarm targets']);
  expect((await show('GET', '/api/recurring-alarms/7')).map((entry: { command: string }) => entry.command)).toEqual([
    'recurring-alarm get',
  ]);
  // An enum value the handler refuses matches nothing.
  expect(await show('PUT', '/api/prompts/typo')).toEqual([]);
  expect((await show('PUT', '/api/prompts/group')).map((entry: { command: string }) => entry.command)).toEqual([
    'prompt save',
  ]);
  // So does an id that is not a decimal, which the handler would reject.
  expect(await show('GET', '/api/invocations/not-a-number')).toEqual([]);
  expect((await show('GET', '/api/invocations/42')).map((entry: { command: string }) => entry.command)).toEqual([
    'invocation show',
  ]);
});
