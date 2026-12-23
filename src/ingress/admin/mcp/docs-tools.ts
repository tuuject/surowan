import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { DocsError, type DocsCatalog, type DocsLocaleFilter, docsIndex, docsRead, docsSearch } from './docs.ts';

export const DOCS_TOOL_NAMES = ['surowan_docs_index', 'surowan_docs_search', 'surowan_docs_read'] as const;

export const DOCS_TOOLS: readonly Tool[] = [
  {
    name: 'surowan_docs_index',
    description:
      'List the public Surowan documents packed with this runtime: stable ids, titles, short descriptions, categories and parent ids. Does not return document bodies. Read permission; no model call.',
    inputSchema: {
      type: 'object',
      properties: {
        dry_run: { type: 'boolean', description: 'Return the request that would be sent without sending it.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'surowan_docs_search',
    description:
      'Search packed Surowan documents by keyword across titles, headings and bodies. Returns ranked hits with document id, title, matching section and a short snippet. Read permission; no model call.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword or phrase to search for.' },
        locale: {
          type: 'string',
          enum: ['zh', 'en', 'all'],
          description: 'Restrict manual pages to one language. Skill documents are always included. Default all.',
        },
        limit: { type: 'integer', description: 'Maximum hits to return, 1–20. Default 8.' },
        dry_run: { type: 'boolean', description: 'Return the request that would be sent without sending it.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'surowan_docs_read',
    description:
      'Read one packed Surowan document by id, optionally one section, with UTF-8 pagination for long pages. Markdown structure is preserved. Unknown ids or sections return an error. Read permission; no model call.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Document id from surowan_docs_index or surowan_docs_search.' },
        section: { type: 'string', description: 'Section slug or heading title. Omit to read the whole document.' },
        offset: { type: 'integer', description: 'UTF-8 byte offset to continue a previous read. Default 0.' },
        limit: { type: 'integer', description: 'Maximum UTF-8 bytes to return. Default 32768, max 262144.' },
        full: {
          type: 'boolean',
          description: 'When true, raise the default page size so a whole document can be returned if it fits.',
        },
        dry_run: { type: 'boolean', description: 'Return the request that would be sent without sending it.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

export function isDocsTool(name: string): boolean {
  return (DOCS_TOOL_NAMES as readonly string[]).includes(name);
}

export async function callDocsTool(
  name: string,
  args: Readonly<Record<string, unknown>>,
  catalog: DocsCatalog,
): Promise<CallToolResult> {
  if (args.dry_run === true) {
    return jsonResult({ tool: name, arguments: args, dry_run: true });
  }
  try {
    if (name === 'surowan_docs_index') {
      rejectUnknown(args, ['dry_run']);
      return jsonResult(docsIndex(catalog));
    }
    if (name === 'surowan_docs_search') {
      rejectUnknown(args, ['query', 'locale', 'limit', 'dry_run']);
      const query = stringArg(args, 'query');
      if (query === undefined) {
        throw new DocsError('surowan_docs_search requires query.');
      }
      return jsonResult(
        docsSearch(catalog, query, {
          locale: localeArg(args.locale),
          limit: integerArg(args.limit, 'limit'),
        }),
      );
    }
    if (name === 'surowan_docs_read') {
      rejectUnknown(args, ['id', 'section', 'offset', 'limit', 'full', 'dry_run']);
      const id = stringArg(args, 'id');
      if (id === undefined) {
        throw new DocsError('surowan_docs_read requires id.');
      }
      return jsonResult(
        docsRead(catalog, {
          id,
          section: stringArg(args, 'section'),
          offset: integerArg(args.offset, 'offset'),
          limit: integerArg(args.limit, 'limit'),
          full: args.full === true,
        }),
      );
    }
    return toolError(`Unknown tool: ${name}`);
  } catch (error) {
    if (error instanceof DocsError) {
      return toolError(error.message);
    }
    throw error;
  }
}

function jsonResult(value: object): CallToolResult {
  const structured = value as Record<string, unknown>;
  return {
    content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
  };
}

function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

function rejectUnknown(args: Readonly<Record<string, unknown>>, allowed: readonly string[]): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new DocsError(`Unknown argument: ${key}`);
    }
  }
}

function stringArg(args: Readonly<Record<string, unknown>>, name: string): string | undefined {
  const value = args[name];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new DocsError(`${name} must be a string.`);
  }
  return value;
}

function integerArg(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new DocsError(`${name} must be an integer.`);
  }
  return value;
}

function localeArg(value: unknown): DocsLocaleFilter | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (value === 'zh' || value === 'en' || value === 'all') {
    return value;
  }
  throw new DocsError('locale must be zh, en, or all.');
}
