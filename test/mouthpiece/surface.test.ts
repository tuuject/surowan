/**
 * The route table is what gives the mouthpiece its MCP tool and its CLI
 * command, so a missing or mis-annotated row fails here:
 *  - the row is absent, not `paid`, not confirmed, or hidden from MCP or the CLI;
 *  - the MCP tool starts a billed call without `confirm`, or for a key that
 *    lacks `execute_paid_operations`;
 *  - the tool reaches some other route than the one the panel uses;
 *  - the tool description reads as if the request never left the machine.
 */
import { findPanelSpec, findSurfaceSpec, specAccess, specIsMcpExposed } from '@surowan/admin-surface';
import { expect, test } from 'vitest';
import { modelCalls } from '../../src/store/schema/index.ts';
import { jsonPost, mouthpieceFixture, readJson, request } from './fixtures.ts';

function mcp(method: string, params: Record<string, unknown>, key: string): Request {
  return request(
    '/mcp',
    jsonPost(
      {
        jsonrpc: '2.0',
        id: 1,
        method,
        params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } },
      },
      { 'mcp-protocol-version': '2026-07-28', authorization: `Bearer ${key}` },
    ),
  );
}

test('the surface row makes the draft a billed, confirmed CLI command and MCP tool', async () => {
  const found = findSurfaceSpec('POST', ['mouthpiece', 'drafts']);
  expect(found?.spec).toMatchObject({ command: 'mouthpiece draft', body: true, confirm: 'paid' });
  expect(specAccess(found!.spec)).toBe('paid');
  expect(specIsMcpExposed(found!.spec)).toBe(true);
  expect(found!.spec.revision).toBeUndefined();
  expect(findPanelSpec(['mouthpiece', 'draft'])?.spec).toBe(found!.spec);
  expect(findSurfaceSpec('GET', ['mouthpiece', 'drafts'])).toBeUndefined();

  const fixture = await mouthpieceFixture();
  const paid = await fixture.apiKey('read_paid');
  const listed = await readJson(await fixture.server.handle(mcp('tools/list', {}, paid)));
  const tool = listed.result.tools.find((entry: { name: string }) => entry.name === 'surowan_mouthpiece_draft');
  expect(tool).toBeDefined();
  expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(['body', 'confirm', 'dry_run']);
  // The summary is the tool description an external agent decides on: it must
  // say the call is billed and that the draft is not published, without
  // suggesting the intent and the reference stay on this machine.
  expect(tool.description).toBe(`${found!.spec.summary} (POST /api/mouthpiece/drafts; paid permission)`);
  expect(tool.description).toContain('billed');
  expect(tool.description).toContain('never published');
  expect(tool.description).not.toMatch(/nothing is sent/i);

  const body = { intent: 'Tell them I will come by on Saturday.', material: 'Come visit this weekend!' };
  const unconfirmed = await readJson(
    await fixture.server.handle(mcp('tools/call', { name: 'surowan_mouthpiece_draft', arguments: { body } }, paid)),
  );
  expect(unconfirmed).toMatchObject({
    result: { isError: true, content: [{ type: 'text', text: expect.stringContaining('billed') }] },
  });
  const readOnly = await fixture.apiKey('read_write');
  const denied = await readJson(
    await fixture.server.handle(
      mcp('tools/call', { name: 'surowan_mouthpiece_draft', arguments: { body, confirm: true } }, readOnly),
    ),
  );
  expect(denied).toMatchObject({
    result: { isError: true, content: [{ type: 'text', text: expect.stringContaining('Permission denied') }] },
  });
  expect(fixture.faux.state.callCount).toBe(0);
  expect(fixture.store.orm.select().from(modelCalls).all()).toHaveLength(0);

  fixture.reply('See you Saturday.');
  const drafted = await readJson(
    await fixture.server.handle(
      mcp('tools/call', { name: 'surowan_mouthpiece_draft', arguments: { body, confirm: true } }, paid),
    ),
  );
  expect(drafted.result.isError).not.toBe(true);
  expect(drafted.result.structuredContent).toMatchObject({
    draft: 'See you Saturday.',
    provider: 'agent',
    model: 'agent-model',
  });
  expect(fixture.seen).toHaveLength(1);
  expect(fixture.store.orm.select().from(modelCalls).get()).toMatchObject({ role: 'mouthpiece', state: 'success' });
});
