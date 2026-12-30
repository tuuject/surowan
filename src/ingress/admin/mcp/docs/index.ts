import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { SkillCatalog } from '../skills.ts';
import { headingRanges, parseMarkdown } from './markdown.ts';

/** Packed bilingual manuals, same tree the bot document space reads. */
const BUNDLED_MANUAL_DIR = join(import.meta.dirname, '../../../../manual');
const LOCALES = ['zh', 'en'] as const;

export type DocsLocale = (typeof LOCALES)[number];

export interface DocsIndexEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly parent: string | null;
  readonly kind: 'category' | 'document';
}

export interface DocsSection {
  readonly id: string;
  readonly title: string;
  readonly level: number;
}

export interface DocsDocument {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly parent: string | null;
  readonly locale: DocsLocale | null;
  readonly text: string;
  readonly sections: readonly DocsSection[];
}

export interface DocsCatalog {
  readonly entries: readonly DocsIndexEntry[];
  readonly documents: ReadonlyMap<string, DocsDocument>;
  readonly manualsPacked: boolean;
}

export class DocsError extends Error {
  /** 404 when the id, category or section does not exist; 400 when an argument is unusable. */
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Loads the public product documents this MCP server may serve: the packed
 * bilingual user manual plus the Markdown files of this endpoint's skill.
 * Only those registered documents are addressable; callers never pass a
 * filesystem path.
 */
export async function loadDocsCatalog(options: {
  readonly skillCatalog: SkillCatalog;
  readonly manualRoot?: string;
}): Promise<DocsCatalog> {
  const documents = new Map<string, DocsDocument>();
  const entries: DocsIndexEntry[] = [];
  addSkillDocuments(options.skillCatalog, documents, entries);
  const manualsPacked = await addManualDocuments(options.manualRoot ?? BUNDLED_MANUAL_DIR, documents, entries);
  return { entries, documents, manualsPacked };
}

/**
 * One level of the catalog: every category without `parent`, or the direct
 * children of one category. The whole catalog is too large for one result.
 */
export function docsIndex(
  catalog: DocsCatalog,
  parent?: string,
): {
  readonly manuals_packed: boolean;
  readonly parent: string | null;
  readonly documents: readonly DocsIndexEntry[];
} {
  if (parent !== undefined && !catalog.entries.some((entry) => entry.kind === 'category' && entry.id === parent)) {
    throw new DocsError(`Unknown category id: ${parent}`, 404);
  }
  return {
    manuals_packed: catalog.manualsPacked,
    parent: parent ?? null,
    documents: catalog.entries.filter((entry) =>
      parent === undefined ? entry.kind === 'category' : entry.parent === parent,
    ),
  };
}

function addSkillDocuments(
  catalog: SkillCatalog,
  documents: Map<string, DocsDocument>,
  entries: DocsIndexEntry[],
): void {
  const markdown = catalog.files.filter((file) => file.relativePath.toLowerCase().endsWith('.md'));
  if (markdown.length === 0) {
    return;
  }
  entries.push({
    id: 'mcp',
    title: 'MCP',
    description: 'How an external agent uses this MCP server, including the operating guide for this endpoint.',
    category: 'mcp',
    parent: null,
    kind: 'category',
  });
  for (const file of markdown) {
    const id = skillDocumentId(file.relativePath);
    const parsed = parseMarkdown(file.text, file.relativePath);
    const parent = skillParentId(file.relativePath);
    if (parent !== 'mcp' && !entries.some((entry) => entry.id === parent)) {
      entries.push({
        id: parent,
        title: parent.slice('mcp/'.length),
        description: `Skill documents under ${parent}.`,
        category: 'mcp',
        parent: 'mcp',
        kind: 'category',
      });
    }
    const document = toDocument({
      id,
      title: parsed.title,
      description: parsed.description,
      category: 'mcp',
      parent,
      locale: null,
      text: file.text,
    });
    documents.set(id, document);
    entries.push(indexEntry(document));
  }
}

async function addManualDocuments(
  manualRoot: string,
  documents: Map<string, DocsDocument>,
  entries: DocsIndexEntry[],
): Promise<boolean> {
  let packed = false;
  for (const locale of LOCALES) {
    const loaded = await loadManualLocale(manualRoot, locale, documents, entries);
    packed = packed || loaded;
  }
  return packed;
}

async function loadManualLocale(
  manualRoot: string,
  locale: DocsLocale,
  documents: Map<string, DocsDocument>,
  entries: DocsIndexEntry[],
): Promise<boolean> {
  const candidate = join(manualRoot, locale);
  let root: string;
  try {
    root = await realpath(candidate);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
  if (!(await stat(root)).isDirectory()) {
    return false;
  }
  const localeId = `manual/${locale}`;
  entries.push({
    id: localeId,
    title: locale === 'zh' ? '用户手册（中文）' : 'User manual (English)',
    description:
      locale === 'zh'
        ? '随当前运行版本打包的中文用户手册、配置参考与开发者参考。'
        : 'The English user manual, configuration reference and developer reference packed with this runtime.',
    category: 'manual',
    parent: null,
    kind: 'category',
  });
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
  const categories = new Set<string>();
  for (const path of files) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index += 1) {
      categories.add(`${localeId}/${parts.slice(0, index).join('/')}`);
    }
  }
  for (const categoryId of [...categories].sort()) {
    const name = categoryId.slice(categoryId.lastIndexOf('/') + 1);
    const parent = categoryId.slice(0, categoryId.lastIndexOf('/'));
    entries.push({
      id: categoryId,
      title: name,
      description: locale === 'zh' ? `手册分类 ${name}` : `Manual category ${name}`,
      category: 'manual',
      parent,
      kind: 'category',
    });
  }
  for (const path of files) {
    const file = await realpath(join(root, path));
    if (!file.startsWith(`${root}${sep}`) || !(await stat(file)).isFile()) {
      continue;
    }
    const text = await readFile(file, 'utf8');
    const parsed = parseMarkdown(text, path);
    const id = `${localeId}/${path}`;
    const slash = path.lastIndexOf('/');
    const parent = slash < 0 ? localeId : `${localeId}/${path.slice(0, slash)}`;
    const document = toDocument({
      id,
      title: parsed.title,
      description: parsed.description,
      category: 'manual',
      parent,
      locale,
      text,
    });
    documents.set(id, document);
    entries.push(indexEntry(document));
  }
  return files.length > 0;
}

function skillDocumentId(relativePath: string): string {
  if (relativePath === 'SKILL.md') {
    return 'mcp/skill';
  }
  if (relativePath === 'references/tools.md') {
    return 'mcp/tools';
  }
  return `mcp/${relativePath.replace(/\.md$/iu, '')}`;
}

function skillParentId(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/');
  if (slash < 0) {
    return 'mcp';
  }
  return `mcp/${relativePath.slice(0, slash)}`;
}

function toDocument(input: Omit<DocsDocument, 'sections'>): DocsDocument {
  return { ...input, sections: headingRanges(input.text).map(({ id, title, level }) => ({ id, title, level })) };
}

function indexEntry(document: DocsDocument): DocsIndexEntry {
  return {
    id: document.id,
    title: document.title,
    description: document.description,
    category: document.category,
    parent: document.parent,
    kind: 'document',
  };
}
