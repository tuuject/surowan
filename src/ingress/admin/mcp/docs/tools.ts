import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { type SkillCatalog, skillFile } from '../skills.ts';
import { type DocsCatalog, DocsError, docsIndex } from './index.ts';
import { DOCS_READ_MAX_BYTES, DOCS_READ_MIN_BYTES, docsRead } from './read.ts';
import { DOCS_SEARCH_MAX_QUERY_CHARS, type DocsLocaleFilter, docsSearch } from './search.ts';

export const SKILL_READ_TOOL_NAME = 'surowan_skill_read';

export const DOCS_TOOLS: readonly Tool[] = [
  {
    name: SKILL_READ_TOOL_NAME,
    description:
      'Read the complete Surowan MCP operating guide as Markdown before using administration tools. No arguments, model calls or charges. Available to every authenticated client.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'surowan_docs_index',
    description:
      'Browse the public Surowan documents packed with this runtime. Without parent it lists the categories; with parent it lists the documents and subcategories directly under that category: stable ids, titles and short descriptions, never bodies. Read permission; no model call.',
    inputSchema: {
      type: 'object',
      properties: {
        parent: {
          type: 'string',
          description: 'Category id to open, for example manual/en/guides. Omit to list categories.',
        },
        dry_run: { type: 'boolean', description: 'Check the arguments and echo them without running the lookup.' },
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
        query: {
          type: 'string',
          maxLength: DOCS_SEARCH_MAX_QUERY_CHARS,
          description: 'Keywords, a phrase or a short question.',
        },
        locale: {
          type: 'string',
          enum: ['zh', 'en', 'all'],
          description: 'Restrict manual pages to one language. Skill documents are always included. Default all.',
        },
        limit: { type: 'integer', minimum: 1, description: 'Maximum hits to return, 1–20. Default 8.' },
        dry_run: { type: 'boolean', description: 'Check the arguments and echo them without running the lookup.' },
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
        id: { type: 'string', description: 'Document id from the documentation index or search results.' },
        section: {
          type: 'string',
          description: 'Section slug or heading title; its subsections are included. Omit to read the whole document.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'UTF-8 byte offset: the next_offset of the previous page. Default 0.',
        },
        limit: {
          type: 'integer',
          minimum: DOCS_READ_MIN_BYTES,
          maximum: DOCS_READ_MAX_BYTES,
          description: 'Maximum UTF-8 bytes to return, 4–262144. Default 32768.',
        },
        full: {
          type: 'boolean',
          description: 'When true, raise the default page size so a whole document can be returned if it fits.',
        },
        dry_run: { type: 'boolean', description: 'Check the arguments and echo them without running the lookup.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

export function isDocsTool(name: string): boolean {
  return DOCS_TOOLS.some((tool) => tool.name === name);
}

/**
 * Runs one documentation lookup under the tool's own argument rules. The
 * `/api/docs*` routes use this instead of re-reading the arguments, so a query
 * parameter and a tool argument accept the same values, the same limits and the
 * same pagination, and fail with the same message.
 */
export function parseDocsLookup(
  name: string,
  args: Readonly<Record<string, unknown>>,
): (catalog: DocsCatalog) => object {
  return parseLookup(name, args);
}

/** The guide uses the same manifest as resources/read, independent of manual loading and pagination. */
export async function callDocsTool(
  name: string,
  args: Readonly<Record<string, unknown>>,
  loadCatalog: () => Promise<DocsCatalog>,
  loadSkill: () => Promise<SkillCatalog>,
): Promise<CallToolResult> {
  try {
    if (name === SKILL_READ_TOOL_NAME) {
      rejectUnknown(args, []);
      const catalog = await loadSkill();
      const [guide] = catalog.entries;
      if (guide === undefined) {
        throw new DocsError('The Surowan MCP operating guide is unavailable in this server build.');
      }
      return { content: [{ type: 'text', text: skillFile(catalog, guide.uri).text }] };
    }
    const lookup = parseLookup(name, args);
    if (booleanArg(args, 'dry_run') === true) {
      return jsonResult({ tool: name, arguments: args, dry_run: true });
    }
    return jsonResult(lookup(await loadCatalog()));
  } catch (error) {
    if (error instanceof DocsError) {
      return toolError(error.message);
    }
    throw error;
  }
}

/** Checks the arguments against the tool's schema and returns the lookup they describe. */
function parseLookup(name: string, args: Readonly<Record<string, unknown>>): (catalog: DocsCatalog) => object {
  if (name === 'surowan_docs_index') {
    rejectUnknown(args, ['parent', 'dry_run']);
    const parent = stringArg(args, 'parent');
    return (catalog) => docsIndex(catalog, parent);
  }
  if (name === 'surowan_docs_search') {
    rejectUnknown(args, ['query', 'locale', 'limit', 'dry_run']);
    const query = stringArg(args, 'query');
    if (query === undefined) {
      throw new DocsError('surowan_docs_search requires query.');
    }
    const options = { locale: localeArg(args.locale), limit: integerArg(args.limit, 'limit') };
    return (catalog) => docsSearch(catalog, query, options);
  }
  if (name === 'surowan_docs_read') {
    rejectUnknown(args, ['id', 'section', 'offset', 'limit', 'full', 'dry_run']);
    const id = stringArg(args, 'id');
    if (id === undefined) {
      throw new DocsError('surowan_docs_read requires id.');
    }
    const input = {
      id,
      section: stringArg(args, 'section'),
      offset: integerArg(args.offset, 'offset'),
      limit: integerArg(args.limit, 'limit'),
      full: booleanArg(args, 'full'),
    };
    return (catalog) => docsRead(catalog, input);
  }
  throw new DocsError(`Unknown tool: ${name}`);
}

export function jsonResult(value: object): CallToolResult {
  const structured = value as Record<string, unknown>;
  return {
    content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
  };
}

export function toolError(message: string): CallToolResult {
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

function booleanArg(args: Readonly<Record<string, unknown>>, name: string): boolean | undefined {
  const value = args[name];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw new DocsError(`${name} must be a boolean.`);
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
