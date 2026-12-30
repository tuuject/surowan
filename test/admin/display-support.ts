/**
 * The helpers the display tests share: the routes every declaration owns, the
 * block shapes, and the small lookups the field assertions repeat.
 */
import { expect } from 'vitest';
import { DISPLAY_MEDIA_TYPE } from '../../src/ingress/admin/display/index.ts';

export const DISPLAY_HEADERS = { accept: DISPLAY_MEDIA_TYPE };

/** The detail view of one route. */
export function showPath(method: string, path: string): string {
  return `/api/catalog/command?method=${encodeURIComponent(method)}&path=${encodeURIComponent(path)}`;
}

/** `Response.json()` is `unknown` under Node's types; the tests index into bodies freely. */
export async function readJson(response: Response): Promise<any> {
  return await response.json();
}

export interface DisplayRoute {
  readonly command: string;
  readonly method: string;
  readonly path: string;
}

/**
 * Every declared route with the request that answers it, so the same table can
 * check that a declaration exists and that it shows the right values.
 */
export function displayRoutes(invocationId: bigint): readonly DisplayRoute[] {
  return [
    { command: 'key show', method: 'GET', path: '/api/key' },
    { command: 'version show', method: 'GET', path: '/api/version' },
    { command: 'overview', method: 'GET', path: '/api/overview' },
    { command: 'usage', method: 'GET', path: '/api/usage' },
    { command: 'cost list', method: 'GET', path: '/api/costs' },
    { command: 'cost summary', method: 'GET', path: '/api/costs/summary' },
    { command: 'chat list', method: 'GET', path: '/api/chats' },
    { command: 'provider list', method: 'GET', path: '/api/providers' },
    { command: 'models list', method: 'GET', path: '/api/models' },
    { command: 'invocation list', method: 'GET', path: '/api/invocations' },
    { command: 'invocation show', method: 'GET', path: `/api/invocations/${invocationId.toString()}` },
    { command: 'warning list', method: 'GET', path: '/api/warnings' },
    { command: 'memo list', method: 'GET', path: '/api/memories' },
    { command: 'prompt versions', method: 'GET', path: '/api/prompts/versions?scope=global' },
    { command: 'config status', method: 'GET', path: '/api/config/status' },
    { command: 'catalog browse', method: 'GET', path: '/api/catalog' },
    { command: 'catalog group', method: 'GET', path: '/api/catalog/groups?group=invocations' },
    { command: 'catalog search', method: 'GET', path: '/api/catalog/search?query=invocation' },
    {
      command: 'catalog show',
      method: 'GET',
      path: '/api/catalog/command?method=GET&path=%2Fapi%2Foverview',
    },
    { command: 'docs index', method: 'GET', path: '/api/docs' },
    { command: 'docs search', method: 'GET', path: '/api/docs/search?query=replay' },
    { command: 'docs read', method: 'GET', path: '/api/docs/read?id=mcp/skill' },
  ];
}

/** Every block must be one of the four shapes with string content, or a client cannot render it. */
export function assertBlocks(document: unknown): void {
  expect(typeof document, 'the document is an object').toBe('object');
  const blocks = (document as { blocks?: unknown }).blocks;
  expect(Array.isArray(blocks)).toBe(true);
  expect(Object.keys(document as object)).toEqual(['blocks']);
  for (const block of blocks as Record<string, unknown>[]) {
    expect(['text', 'table', 'key-value', 'markdown'], JSON.stringify(block)).toContain(block.format);
    if ('title' in block) {
      expect(typeof block.title, 'title is a string').toBe('string');
    }
    if (block.format === 'text') {
      expect(typeof block.text).toBe('string');
    } else if (block.format === 'markdown') {
      expect(typeof block.markdown).toBe('string');
    } else if (block.format === 'table') {
      const columns = block.columns as unknown[];
      const rows = block.rows as unknown[][];
      expect(columns.length).toBeGreaterThan(0);
      expect(columns.every((column) => typeof column === 'string')).toBe(true);
      for (const row of rows) {
        expect(row, JSON.stringify(row)).toHaveLength(columns.length);
        expect(
          row.every((cell) => typeof cell === 'string'),
          JSON.stringify(row),
        ).toBe(true);
      }
    } else {
      const items = block.items as { key: unknown; value: unknown }[];
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        expect(typeof item.key).toBe('string');
        expect(typeof item.value).toBe('string');
      }
    }
  }
}

export function textOf(document: unknown): string {
  return JSON.stringify(document);
}

export function blocksOf(document: { blocks: readonly Record<string, unknown>[] }): readonly Record<string, unknown>[] {
  return document.blocks;
}

export function keyValue(blocks: readonly Record<string, unknown>[], title: string): { key: string; value: string }[] {
  const found = blocks.find((block) => block.format === 'key-value' && block.title === title);
  return ((found?.items as { key: string; value: string }[] | undefined) ?? []).filter((item) => item !== undefined);
}

/** One value of a key-value block; `undefined` when the block or the key is missing. */
export function fieldOf(blocks: readonly Record<string, unknown>[], title: string, key: string): string | undefined {
  return keyValue(blocks, title).find((item) => item.key === key)?.value;
}

export function tableOf(blocks: readonly Record<string, unknown>[], title: string): string[][] {
  const found = blocks.find((block) => block.format === 'table' && block.title === title);
  return (found?.rows as string[][] | undefined) ?? [];
}
