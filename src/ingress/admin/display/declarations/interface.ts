import {
  type DisplayBlock,
  type DisplayItem,
  field,
  items,
  keyValueBlock,
  list,
  markdownBlock,
  NONE,
  num,
  str,
  tableBlock,
  textBlock,
  truncate,
  yes,
} from '../blocks.ts';
import { type Declaration, pageBlocks } from './reads.ts';

/**
 * The interface a thin client browses: the API catalog and the Help Center.
 *
 * The detail view repeats every field the JSON answer carries, because it is
 * what a `help` command shows an agent before it writes a request: the summary,
 * the query parameters with their descriptions, the path parameters with their
 * enum values, the request-body kind with its whole-text field and fixed body,
 * where the revision comes from and the manual pointers.
 */

function catalogBrowse(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'groups').map((row) => [
    str(field(row, 'id')),
    str(field(row, 'page')),
    str(field(row, 'title')),
    num(field(row, 'count')),
  ]);
  return [tableBlock(['group', 'page', 'title', 'routes'], rows, 'API catalog')];
}

function catalogCommands(title: string, body: unknown): readonly DisplayBlock[] {
  const commands = items(body, 'commands');
  const query = field(body, 'query');
  if (commands.length === 0) {
    // An empty table is a question the caller has to re-ask, not an answer. The
    // search is the only one of the two that can legitimately come back empty.
    return [
      textBlock(
        typeof query === 'string' && query.length > 0
          ? `No command matches ${query}. Try a shorter or more general keyword, or browse the groups with GET /api/catalog.`
          : 'This group lists no command a programmatic credential can reach.',
      ),
    ];
  }
  const rows = commands.map((row) => [
    str(field(row, 'command')),
    str(field(row, 'method')),
    str(field(row, 'path')),
    str(field(row, 'access')),
    yes(field(row, 'allowed')),
    str(field(row, 'confirm')),
    truncate(field(row, 'summary'), 70),
  ]);
  // The search pages its hits; the note keeps `total` and how to continue.
  return [
    ...pageBlocks(body),
    tableBlock(['command', 'method', 'path', 'access', 'allowed', 'confirm', 'summary'], rows, title),
  ];
}

function catalogShow(body: unknown): readonly DisplayBlock[] {
  const commands = items(body, 'commands');
  if (commands.length === 0) {
    // An empty array means "no route this credential can reach", whether the
    // route does not exist or is outside its reach; the caller needs to be told
    // which question to ask next instead of staring at nothing.
    return [
      textBlock(
        `No route reachable by this credential matches ${str(field(body, 'method'))} ${str(field(body, 'path'))}.`,
      ),
      textBlock('Search the catalog to find the command you are looking for: GET /api/catalog/search?query=…'),
    ];
  }
  return commands.flatMap((row) => commandBlocks(row));
}

/**
 * Rows that would print a placeholder or a bare `no`: an empty line reads as a
 * field that is missing rather than absent, and a `no` flag adds nothing next to
 * the field name. `allowed` is not filtered, because its answer is the point.
 */
function compact(rows: readonly { readonly key: string; readonly value: string }[]): DisplayItem[] {
  return rows.filter((row) => row.value !== NONE && row.value.length > 0 && row.value !== 'no');
}

function commandBlocks(row: unknown): readonly DisplayBlock[] {
  const detail = field(row, 'revision_detail');
  const body = field(row, 'body');
  const blocks: DisplayBlock[] = [
    keyValueBlock(
      [
        { key: 'command', value: str(field(row, 'command')) },
        // The group is what the caller needs to browse the commands beside this one.
        { key: 'group', value: str(field(field(row, 'documentation'), 'group')) },
        { key: 'method', value: str(field(row, 'method')) },
        { key: 'path', value: str(field(row, 'path')) },
        { key: 'summary', value: str(field(row, 'summary')) },
        { key: 'access', value: str(field(row, 'access')) },
        { key: 'allowed', value: yes(field(row, 'allowed')) },
        ...compact([
          { key: 'programmatic only', value: yes(field(row, 'programmatic_only')) },
          { key: 'confirm', value: str(field(row, 'confirm')) },
          { key: 'revision', value: str(field(row, 'revision')) },
          { key: 'revision automatic', value: yes(field(detail, 'automatic')) },
          { key: 'revision value field', value: str(field(detail, 'value_field')) },
          { key: 'revision hint', value: str(field(detail, 'hint')) },
          { key: 'body', value: str(field(body, 'kind')) },
          { key: 'body text field', value: str(field(body, 'file_field')) },
          { key: 'body fixed', value: str(field(body, 'fixed')) },
          { key: 'response', value: str(field(row, 'response')) },
          { key: 'display', value: yes(field(row, 'has_display')) },
          { key: 'origin must match admin.public_url', value: yes(field(row, 'origin')) },
        ]),
      ],
      str(field(row, 'command')),
    ),
  ];
  const positional = items(row, 'positional');
  if (positional.length > 0) {
    blocks.push(
      tableBlock(
        ['path parameter', 'kind', 'values', 'optional'],
        positional.map((arg) => [
          str(field(arg, 'name')),
          str(field(arg, 'kind')),
          field(arg, 'values') === null ? '—' : listValues(field(arg, 'values')),
          yes(field(arg, 'optional')),
        ]),
        'Path parameters',
      ),
    );
  }
  const query = items(row, 'query');
  if (query.length > 0) {
    blocks.push(
      tableBlock(
        ['query parameter', 'description'],
        query.map((arg) => [str(field(arg, 'key')), str(field(arg, 'description'))]),
        'Query parameters',
      ),
    );
  }
  const cleared = items(row, 'null_cleared_by');
  if (cleared.length > 0) {
    // A raw HTTP handler accepts the null and writes it with the rest; the field
    // is the client's cue that this one needs a confirmation first.
    blocks.push(
      tableBlock(
        ['field', 'clear with', 'method', 'path'],
        cleared.map((entry) => [
          str(field(entry, 'field')),
          str(field(entry, 'command')),
          str(field(entry, 'method')),
          str(field(entry, 'path')),
        ]),
        'Body fields whose null is destructive',
      ),
    );
  }
  const reads = items(detail, 'reads');
  if (reads.length > 0) {
    blocks.push(
      tableBlock(
        ['step', 'read', 'query', 'fields'],
        reads.map((read, index) => [
          String(index + 1),
          `${str(field(read, 'method'))} ${str(field(read, 'path'))}`,
          list(field(read, 'query'), 'key') === '—'
            ? '—'
            : items(read, 'query')
                .map((entry) => `${str(field(entry, 'key'))}=${str(field(entry, 'value'))}`)
                .join('&'),
          list(field(read, 'fields')),
        ]),
        'Revision reads',
      ),
    );
  }
  const pages = items(field(row, 'documentation'), 'pages');
  if (pages.length > 0) {
    blocks.push(
      tableBlock(
        ['manual', 'locale', 'id', 'section'],
        pages.map((page) => [
          str(field(page, 'kind')),
          str(field(page, 'locale')),
          str(field(page, 'id')),
          str(field(page, 'section')),
        ]),
        'Documentation',
      ),
    );
  }
  return blocks;
}

function listValues(value: unknown): string {
  return Array.isArray(value) ? value.map((entry) => str(entry)).join(', ') : str(value);
}

function docsIndex(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'documents').map((row) => [
    str(field(row, 'kind')),
    str(field(row, 'id')),
    str(field(row, 'title')),
    truncate(field(row, 'description'), 70),
  ]);
  return [
    keyValueBlock(
      [
        { key: 'parent', value: str(field(body, 'parent')) },
        { key: 'manuals_packed', value: yes(field(body, 'manuals_packed')) },
      ],
      'Help Center',
    ),
    tableBlock(['kind', 'id', 'title', 'description'], rows, 'Documents'),
  ];
}

function docsSearch(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'hits').map((row) => [
    str(field(row, 'id')),
    str(field(row, 'title')),
    str(field(row, 'section')),
    num(field(row, 'score')),
    str(field(row, 'snippet')),
  ]);
  return [
    tableBlock(
      ['id', 'title', 'section', 'score', 'snippet'],
      rows,
      `Help Center search: ${str(field(body, 'query'))}`,
    ),
  ];
}

function docsRead(body: unknown): readonly DisplayBlock[] {
  const next = field(body, 'next_offset');
  const blocks: DisplayBlock[] = [];
  if (next !== null && next !== undefined) {
    // `next_offset` is the first byte the next page holds, so the last byte shown
    // is the one before it.
    blocks.push(
      textBlock(
        `Showing bytes ${num(field(body, 'offset'))}–${num(Number(next) - 1)} of ${num(field(body, 'bytes'))}; continue with offset=${num(next)}`,
        'Page',
      ),
    );
  }
  blocks.push(markdownBlock(str(field(body, 'text')), `${str(field(body, 'title'))} (${str(field(body, 'id'))})`));
  return blocks;
}

export const DECLARATIONS: ReadonlyMap<string, Declaration> = new Map<string, Declaration>([
  ['catalog browse', catalogBrowse],
  ['catalog group', (body) => catalogCommands('Catalog group', body)],
  ['catalog search', (body) => catalogCommands('Catalog search', body)],
  ['catalog show', catalogShow],
  ['docs index', docsIndex],
  ['docs search', docsSearch],
  ['docs read', docsRead],
]);
