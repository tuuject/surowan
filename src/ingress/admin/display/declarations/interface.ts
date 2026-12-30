import {
  type DisplayBlock,
  field,
  items,
  keyValueBlock,
  markdownBlock,
  num,
  str,
  tableBlock,
  textBlock,
  truncate,
  yes,
} from '../blocks.ts';
import { contractBlock, type Declaration } from './reads.ts';

/**
 * The interface a thin client browses: the API catalog and the Help Center. The
 * blocks carry the same contract version the JSON does.
 */

function catalogBrowseCommand(body: unknown): readonly DisplayBlock[] {
  return catalogCommands('Catalog group', body);
}

function catalogSearchCommand(body: unknown): readonly DisplayBlock[] {
  return catalogCommands('Catalog search', body);
}

export const DECLARATIONS: ReadonlyMap<string, Declaration> = new Map<string, Declaration>([
  ['catalog browse', catalogBrowse],
  ['catalog group', catalogBrowseCommand],
  ['catalog search', catalogSearchCommand],
  ['catalog show', catalogShow],
  ['docs index', docsIndex],
  ['docs search', docsSearch],
  ['docs read', docsRead],
]);

function catalogBrowse(body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'groups').map((row) => [
    str(field(row, 'id')),
    str(field(row, 'page')),
    str(field(row, 'title')),
    num(field(row, 'count')),
  ]);
  return [contractBlock(body), tableBlock(['group', 'page', 'title', 'routes'], rows, 'API catalog')];
}

function catalogCommands(title: string, body: unknown): readonly DisplayBlock[] {
  const rows = items(body, 'commands').map((row) => [
    str(field(row, 'command')),
    str(field(row, 'method')),
    str(field(row, 'path')),
    str(field(row, 'access')),
    yes(field(row, 'allowed')),
    str(field(row, 'confirm')),
    truncate(field(row, 'summary'), 70),
  ]);
  return [
    contractBlock(body),
    tableBlock(['command', 'method', 'path', 'access', 'allowed', 'confirm', 'summary'], rows, title),
  ];
}

function catalogShow(body: unknown): readonly DisplayBlock[] {
  return [
    contractBlock(body),
    ...items(body, 'commands').map((row) => {
      const fields = [
        { key: 'command', value: str(field(row, 'command')) },
        { key: 'method', value: str(field(row, 'method')) },
        { key: 'path', value: str(field(row, 'path')) },
        { key: 'access', value: str(field(row, 'access')) },
        { key: 'allowed', value: yes(field(row, 'allowed')) },
        { key: 'confirm', value: str(field(row, 'confirm')) },
        { key: 'revision', value: str(field(field(row, 'revision'), 'kind')) },
        { key: 'body', value: str(field(field(row, 'body'), 'kind')) },
        { key: 'response', value: str(field(row, 'response')) },
        { key: 'display', value: yes(field(row, 'has_display')) },
      ];
      const positional = items(row, 'positional').map((arg) => `${str(field(arg, 'name'))}:${str(field(arg, 'kind'))}`);
      if (positional.length > 0) {
        fields.push({ key: 'path parameters', value: positional.join(', ') });
      }
      const query = items(row, 'query').map((arg) => str(field(arg, 'key')));
      if (query.length > 0) {
        fields.push({ key: 'query', value: query.join(', ') });
      }
      const pages = items(field(row, 'documentation'), 'pages').map(
        (page) => `${str(field(page, 'locale'))}: ${str(field(page, 'id'))} § ${str(field(page, 'section'))}`,
      );
      if (pages.length > 0) {
        fields.push({ key: 'manual', value: pages.join(' | ') });
      }
      return keyValueBlock(fields, str(field(row, 'command')));
    }),
  ];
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
    truncate(field(row, 'snippet'), 80),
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
    blocks.push(
      textBlock(
        `Showing bytes ${num(field(body, 'offset'))}– of ${num(field(body, 'bytes'))}; continue with offset=${num(next)}`,
        'Page',
      ),
    );
  }
  blocks.push(markdownBlock(str(field(body, 'text')), `${str(field(body, 'title'))} (${str(field(body, 'id'))})`));
  return blocks;
}
