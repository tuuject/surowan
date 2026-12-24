import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { specAccess } from '@surowan/admin-surface';
import { type ApiKeyMode, createApiKey, permissionsFromMode } from '../../src/ingress/admin/api-keys.ts';
import { MINIMAL_CATALOG } from '../../src/ingress/admin/mcp/minimal.ts';
import { MINIMAL_SKILL_ROOT } from '../../src/ingress/admin/mcp/skills.ts';
import { TOOL_CATALOG, type ToolContext } from '../../src/ingress/admin/mcp/tools.ts';
import { bearer, fixture, installAdminApiKeyHooks, post, readJson } from './api-keys-fixtures.ts';

installAdminApiKeyHooks();

const minimal = '/mcp/minimal';
const names = ['surowan_skill_read', 'surowan_key_show', 'surowan_help', 'surowan_run_read', 'surowan_run_write'];
const skillUri = 'skill://surowan-mcp-minimal/SKILL.md';
const standardUri = 'skill://surowan-mcp/SKILL.md';

function context(mode: ApiKeyMode = 'all', callAdmin?: ToolContext['callAdmin']): ToolContext {
  async function unexpected(): Promise<never> {
    throw new Error('Unexpected Admin API or document lookup');
  }
  return {
    mode,
    permissions: permissionsFromMode(mode),
    token: 'unused',
    signal: new AbortController().signal,
    docs: unexpected,
    skill: unexpected,
    callAdmin: callAdmin ?? unexpected,
  };
}

for (const modern of [true, false]) {
  test(`minimal ${modern ? 'discovery' : 'initialize'} exposes exactly five tools and its own skill`, async () => {
    const { store, server } = await fixture();
    try {
      const { key } = createApiKey(store.orm, 'minimal', 'read');
      let id = 0;
      const send = async (method: string, params: object = {}, path = minimal) => {
        const request = post(
          path,
          { jsonrpc: '2.0', id: ++id, method, params },
          {
            ...bearer(key),
            accept: 'application/json, text/event-stream',
            ...(modern ? { 'mcp-protocol-version': '2026-07-28' } : {}),
          },
        );
        return await readJson(await server.handle(request));
      };
      const call = async (name: string, args: object = {}, path = minimal) =>
        (await send('tools/call', { name, arguments: args }, path)).result;
      const handshake = modern
        ? await send('server/discover')
        : await send('initialize', {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'minimal-test', version: '1' },
          });
      const instructions = handshake.result.instructions;
      expect(instructions).toContain('surowan_help');
      expect(instructions).not.toContain('skill://');
      const { tools } = (await send('tools/list')).result;
      expect(tools.map((tool: { name: string }) => tool.name)).toEqual(names);
      expect(Buffer.byteLength(JSON.stringify({ tools }))).toBeLessThan(8192);
      expect(tools.map((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint)).toEqual([
        true,
        true,
        true,
        true,
        false,
      ]);
      const guide = await readFile(join(MINIMAL_SKILL_ROOT, 'SKILL.md'), 'utf8');
      expect((await call('surowan_skill_read')).content).toEqual([{ type: 'text', text: guide }]);
      for (const text of [guide, instructions]) {
        expect(new Set(text.match(/surowan_[a-z_]+/g))).toEqual(new Set(names));
      }
      expect((await call('surowan_key_show')).structuredContent.mode).toBe('read');
      const detail = (await call('surowan_help', { command: 'invocation list' })).structuredContent;
      expect(detail).toMatchObject({ command: 'invocation list', dispatcher: 'surowan_run_read', allowed: true });
      const result = await call(detail.dispatcher, { command: detail.command, args: { limit: '1' } });
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.items).toEqual([]);
      const doc = await call('surowan_run_read', { command: 'docs read', args: { id: 'mcp/skill' } });
      expect(doc.structuredContent.text).toBe(guide);
      for (const name of ['surowan_invocation_list', 'surowan_harness_update', 'surowan_docs_search']) {
        expect((await call(name)).isError, name).toBe(true);
      }
      const list = (await send('skills/list')).result.skills;
      expect(list).toMatchObject([{ uri: skillUri, frontmatter: { name: 'surowan-mcp-minimal' } }]);
      expect((await send('skills/get', { uri: skillUri })).result.skill).toEqual(list[0]);
      expect((await send('resources/list')).result.resources).toMatchObject([{ uri: skillUri }]);
      expect((await send('resources/read', { uri: skillUri })).result.contents[0].text).toBe(guide);
      expect((await send('resources/read', { uri: standardUri })).error.code).toBe(-32602);
      expect((await send('resources/read', { uri: skillUri }, '/mcp')).error.code).toBe(-32602);
      expect((await send('skills/list', {}, '/mcp')).result.skills[0].uri).toBe(standardUri);
      expect((await call('surowan_skill_read', {}, '/mcp')).content[0].text).not.toBe(guide);
      for (const path of ['/mcp', '/mcp/full']) {
        expect((await send('tools/list', {}, path)).result.tools).toEqual(TOOL_CATALOG.tools);
        expect((await call('surowan_run_write', {}, path)).isError).toBe(true);
      }
      expect((await server.handle(post(minimal, {}))).status).toBe(401);
      expect((await server.handle(post(`${minimal}/other`, {}, bearer(key)))).status).toBe(404);
    } finally {
      store.close();
    }
  });
}

test('help ranks commands, pages the visible catalog and calculates permission for this caller', async () => {
  const help = async (args: object, mode: ApiKeyMode = 'read') =>
    (await MINIMAL_CATALOG.call('surowan_help', { ...args }, context(mode))).structuredContent;
  const replay = await help({ query: 'replay' });
  expect(replay?.commands).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        command: 'invocation replay-preflight',
        allowed: true,
        access: 'read',
        dispatcher: 'surowan_run_read',
      }),
      expect.objectContaining({
        command: 'invocation replay',
        allowed: false,
        access: 'paid',
        confirm: 'paid',
        dispatcher: 'surowan_run_write',
      }),
    ]),
  );
  expect(await help({ command: 'invocation replay' }, 'read_paid')).toMatchObject({ allowed: true, confirm: 'paid' });
  expect(await help({ command: 'invocation resume' }, 'read_paid')).toMatchObject({
    allowed: false,
    access: 'write+paid',
  });
  expect(await help({ command: 'prompt save' }, 'read_write')).toMatchObject({
    method: 'PUT',
    path: '/api/prompts/:scope',
    allowed: true,
    revision: 'prompt',
    confirm: null,
    input_schema: { required: ['scope', 'body', 'if_match'] },
    example: {
      name: 'surowan_run_write',
      arguments: { command: 'prompt save', args: { scope: 'global', dry_run: true } },
    },
  });
  const seen: string[] = [];
  let offset: number | null = 0;
  do {
    const page = await help(offset ? { offset } : {});
    const rows = page?.commands as { command: string }[];
    expect(rows.length).toBeLessThanOrEqual(10);
    seen.push(...rows.map((row) => row.command));
    offset = page?.next_offset as number | null;
    expect(offset === null || offset === seen.length).toBe(true);
  } while (offset !== null);
  expect(seen).toEqual([
    ...TOOL_CATALOG.entries.map(({ spec }) => spec.command),
    'docs index',
    'docs search',
    'docs read',
  ]);
  expect(await help({ query: 'nonexistentqqqq' })).toMatchObject({ commands: [], next_offset: null });
});

test('every exposed command preview matches the standard tool and refuses the opposite dispatcher', async () => {
  const ctx = context();
  for (const { spec, tool } of TOOL_CATALOG.entries) {
    const { command } = spec;
    const { structuredContent: detail } = await MINIMAL_CATALOG.call('surowan_help', { command }, ctx);
    const read = specAccess(spec) === 'read';
    const name = read ? 'surowan_run_read' : 'surowan_run_write';
    expect(detail, command).toMatchObject({
      dispatcher: name,
      access: specAccess(spec),
      input_schema: tool.inputSchema,
      allowed: true,
    });
    const preview = detail?.example as { name: string; arguments: { command: string; args: Record<string, unknown> } };
    expect(preview, command).toMatchObject({ name, arguments: { command, args: { dry_run: true } } });
    const result = await MINIMAL_CATALOG.call(name, preview.arguments, ctx);
    expect(result.isError, command).toBeUndefined();
    expect(result, command).toEqual(await TOOL_CATALOG.call(tool.name, preview.arguments.args, ctx));
    const wrong = await MINIMAL_CATALOG.call(read ? 'surowan_run_write' : 'surowan_run_read', preview.arguments, ctx);
    expect(wrong, command).toMatchObject({ isError: true, content: [{ text: expect.stringContaining(name) }] });
  }
});

test('malformed envelopes, unknown commands and invalid arguments never reach Admin', async () => {
  const ctx = context();
  for (const name of ['surowan_help', 'surowan_run_read', 'surowan_run_write']) {
    for (const command of [
      'setup',
      'api-keys',
      'auth login',
      'keychain list',
      'surowan_help',
      '/api/overview',
      'nope',
    ]) {
      expect((await MINIMAL_CATALOG.call(name, { command }, ctx)).isError, command).toBe(true);
    }
  }
  for (const input of [
    { query: 'a'.repeat(201) },
    { query: 'x', command: 'overview' },
    { command: 'overview', offset: 0 },
    { offset: -1 },
    { path: 'config.jsonc' },
  ]) {
    expect((await MINIMAL_CATALOG.call('surowan_help', input, ctx)).isError).toBe(true);
  }
  for (const input of [
    {},
    { command: 'chat delete', args: [] },
    { command: 'chat delete', confirm: true },
    { command: 'chat delete', args: null },
    { command: 'chat delete', args: { id: 123, confirm: true } },
    { command: 'chat delete', args: { id: '123', confirm: 'yes' } },
    { command: 'prompt save', args: { scope: 'no', body: {}, if_match: 'a' } },
    { command: 'prompt save', args: { scope: 'global', body: [], if_match: 'a' } },
    { command: 'wake', args: { dry_run: 'true' } },
    { command: 'wake', args: { bogus: true } },
    { command: 'wake', dry_run: true },
  ]) {
    expect((await MINIMAL_CATALOG.call('surowan_run_write', input, ctx)).isError, JSON.stringify(input)).toBe(true);
  }
  const refused = await MINIMAL_CATALOG.call(
    'surowan_run_write',
    { command: 'telegram token', args: { body: { token: null } } },
    ctx,
  );
  expect(refused).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('telegram token clear') }],
  });
});

test('shared execution keeps permission, approval, revision and cancellation checks', async () => {
  const requests: Request[] = [];
  const replay = { command: 'invocation replay', args: { id: '12', body: {}, confirm: true } };
  const run = (mode: ApiKeyMode, input: Record<string, unknown>) =>
    MINIMAL_CATALOG.call(
      'surowan_run_write',
      input,
      context(mode, async (request) => {
        requests.push(request);
        return Response.json({ ok: true });
      }),
    );
  for (const mode of ['read', 'read_write'] as const) {
    expect(await run(mode, replay)).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('Permission denied') }],
    });
  }
  expect((await run('read_paid', { command: 'wake' })).isError).toBe(true);
  expect((await run('read_paid', { command: 'invocation resume', args: { id: '12', confirm: true } })).isError).toBe(
    true,
  );
  expect(await run('all', { command: 'invocation replay', args: { id: '12', body: {} } })).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('billed') }],
  });
  expect(await run('all', { command: 'restart' })).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('destructive') }],
  });
  expect(
    (await run('all', { command: 'prompt save', args: { scope: 'global', body: { prompt: 'ok' } } })).isError,
  ).toBe(true);
  expect(requests).toHaveLength(0);
  expect((await run('read_paid', replay)).structuredContent).toEqual({ ok: true });
  expect(requests[0]?.url).toBe('http://surowan.local/api/invocations/12/replay');
  const controller = new AbortController();
  const ctx = context('read_write', async (request) => {
    requests.push(request);
    return Response.json({ ok: true });
  });
  const saved = await MINIMAL_CATALOG.call(
    'surowan_run_write',
    { command: 'prompt save', args: { scope: 'global', body: { prompt: 'ok' }, if_match: 'revision' } },
    { ...ctx, signal: controller.signal },
  );
  expect(saved.structuredContent).toEqual({ ok: true });
  expect(requests[1]?.headers.get('if-match')).toBe('revision');
  expect(await requests[1]?.json()).toEqual({ prompt: 'ok' });
  controller.abort();
  expect(requests[1]?.signal.aborted).toBe(true);
});
