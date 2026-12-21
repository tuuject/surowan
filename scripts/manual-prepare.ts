import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BUNDLED_MANUAL_DIR } from '../src/adapters/local-monolith/doc-spaces.ts';
import type { DocumentationLocale } from '../src/platform/chat-language.ts';
import { DOC_INDEX_PATH, resolveDocPath } from '../src/platform/doc-spaces.ts';
import { FIELDS_INDEX_PAGE, isConfigFieldSectionPage } from './docs/config-fields/index.ts';
import { isGeneratedPage, renderGeneratedPages } from './docs/generated-pages.ts';
import { packedExamplePath, rewritePublicLinks } from './docs/manual-links.ts';
import { isChildSegment, readMetaEntries } from './docs/navigation.ts';
import { docsRoot, exampleNames, exampleSource, repositoryRoot } from './docs/prepare.ts';
import { EXAMPLE_DESCRIPTIONS, type ExampleName, MANUAL_TEXT, type ManualText } from './manual-prepare-text.ts';

export { isChildSegment };

/**
 * The docs site publishes zh (root) and en (`/en/`). The agent manual packs both
 * trees under locale subdirectories (`en/` and `zh/`), with identical relative
 * paths so documentation links resolve in either language.
 */
export const manualContentRoots: Readonly<Record<DocumentationLocale, string>> = {
  en: resolve(docsRoot, 'content/en/docs'),
  zh: resolve(docsRoot, 'content/zh/docs'),
};

/** The English tree, kept for callers that only need a default path. */
export const manualContentRoot = manualContentRoots.en;

interface PackedPage {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  /** Packed content: hand-written pages with public links rewritten, or a generated page. */
  readonly content: string;
}

/**
 * One index item. A navigation directory nests its pages where the parent lists
 * it, instead of being appended after every direct page of the parent.
 */
type PackedBlock =
  | { readonly kind: 'page'; readonly page: PackedPage }
  | { readonly kind: 'group'; readonly label: string; readonly blocks: readonly PackedBlock[] };

interface PackedSection {
  readonly label: string;
  readonly blocks: readonly PackedBlock[];
}

export interface ManualPackResult {
  readonly outDir: string;
  /** Every packed document path relative to `outDir`, locale-prefixed for the bilingual pack. */
  readonly documents: readonly string[];
  /** Packed document paths relative to each locale root. */
  readonly locales: Readonly<Partial<Record<DocumentationLocale, readonly string[]>>>;
}

/**
 * Packs the docs site's Markdown into the runtime resource tree the document
 * tools read. By default both locales are packed under `outDir/en` and
 * `outDir/zh`; passing `contentRoot` packs one fixture tree directly into
 * `outDir` (the tests use this to isolate navigation and rewrite behavior).
 *
 * Pages and sections come from the site's own `_meta.json` navigation and
 * frontmatter, so the agent index cannot drift from the published manual: a
 * page missing from navigation, or a navigation entry without a page, fails
 * the build.
 *
 * Generated pages come from the registry in `scripts/docs/generated-pages.ts`,
 * not from the sidebar: a page navigation lists is packed at that position, the
 * configuration field sections follow their index, and every other generated
 * page lands in "Other pages" instead of disappearing.
 */
export async function packManual(options: {
  readonly outDir: string;
  /** Pack one fixture content root straight into `outDir` (single-language tests). */
  readonly contentRoot?: string;
  /** The locale of a single fixture content root; defaults to English. */
  readonly language?: DocumentationLocale;
  /**
   * Overrides the generated-page registry for a single `contentRoot` pack;
   * bilingual packing always generates each locale separately.
   */
  readonly generatedPages?: ReadonlyMap<string, string>;
}): Promise<ManualPackResult> {
  const outDir = resolve(options.outDir);
  if (outDir === repositoryRoot || repositoryRoot.startsWith(`${outDir}${sep}`)) {
    throw new Error(`Refusing to pack the manual into ${outDir}`);
  }
  if (options.contentRoot !== undefined) {
    const language = options.language ?? 'en';
    const built = await buildOneLocale({
      language,
      contentRoot: resolve(options.contentRoot),
      generatedPages: options.generatedPages ?? renderGeneratedPages(language),
    });
    await removeStaleDocuments(outDir);
    await writeLocale(outDir, built);
    return { outDir, documents: built.documents, locales: { [language]: built.documents } };
  }
  if (options.generatedPages !== undefined) {
    throw new Error('generatedPages requires contentRoot; bilingual packing uses per-locale generated pages');
  }
  const builtByLocale: Record<DocumentationLocale, BuiltLocale> = {
    en: await buildOneLocale({
      language: 'en',
      contentRoot: manualContentRoots.en,
      generatedPages: renderGeneratedPages('en'),
    }),
    zh: await buildOneLocale({
      language: 'zh',
      contentRoot: manualContentRoots.zh,
      generatedPages: renderGeneratedPages('zh'),
    }),
  };
  // Both trees are validated before the old bundle is removed.
  await removeStaleDocuments(outDir);
  const byLocale: Partial<Record<DocumentationLocale, readonly string[]>> = {};
  const documents: string[] = [];
  for (const language of ['en', 'zh'] as const) {
    const built = builtByLocale[language];
    await writeLocale(join(outDir, language), built);
    byLocale[language] = built.documents;
    documents.push(...built.documents.map((path) => `${language}/${path}`));
  }
  return {
    outDir,
    documents,
    locales: byLocale as Readonly<Record<DocumentationLocale, readonly string[]>>,
  };
}

interface BuildOneOptions {
  readonly language: DocumentationLocale;
  readonly contentRoot: string;
  readonly generatedPages: ReadonlyMap<string, string>;
}

interface BuiltLocale {
  readonly pages: readonly PackedPage[];
  readonly index: string;
  readonly documents: readonly string[];
}

async function buildOneLocale(options: BuildOneOptions): Promise<BuiltLocale> {
  const { language, contentRoot, generatedPages } = options;
  const text = MANUAL_TEXT[language];
  const packed = new Set<string>();
  const rootPages: PackedPage[] = [];
  const sections: PackedSection[] = [];
  for (const entry of readMetaEntries(contentRoot)) {
    // Root pages form one flat Overview list; a header there has nothing to title.
    if (typeof entry !== 'string' && entry.type === 'section-header') {
      continue;
    }
    if (typeof entry === 'string' || entry.type === 'file') {
      const name = typeof entry === 'string' ? entry : entry.name;
      // The pack generates its own root index; the site's landing page is navigation for humans.
      if (name === 'index') {
        continue;
      }
      const page = await readPage(contentRoot, language, `${name}.md`, generatedPages);
      rootPages.push(page);
      packed.add(page.path);
      continue;
    }
    sections.push(await packSection(contentRoot, language, entry.name, entry.label, generatedPages, packed));
  }
  // Pages the site links but does not list in its sidebar still exist and stay
  // readable, in a clearly marked section instead of being dropped from the index.
  const unlisted = new Map<string, PackedPage>();
  for (const path of await listUnlistedPages(contentRoot, packed)) {
    unlisted.set(path, await readPage(contentRoot, language, path, generatedPages));
  }
  // Generated pages the sidebar does not reach are still part of the registry.
  for (const path of [...generatedPages.keys()].sort()) {
    if (!packed.has(path)) {
      unlisted.set(path, await readPage(contentRoot, language, path, generatedPages));
    }
  }
  // The site's downloadable examples are what its deployment pages tell readers
  // to start from, so the pack ships them as readable pages instead of dead links.
  const examples: PackedPage[] = [];
  for (const name of exampleNames) {
    examples.push(await readExample(name, language));
  }
  const packedSections: PackedSection[] = [
    ...sections,
    { label: text.examplesLabel, blocks: examples.map(pageBlock) },
    ...(unlisted.size === 0 ? [] : [{ label: text.otherPagesLabel, blocks: [...unlisted.values()].map(pageBlock) }]),
  ];
  const documents = [...packedSections.flatMap((section) => flattenBlocks(section.blocks)), ...rootPages];
  return {
    pages: documents,
    index: renderIndex({ text, sections: packedSections, rootPages }),
    documents: documents.map((page) => page.path),
  };
}

async function writeLocale(outDir: string, built: BuiltLocale): Promise<void> {
  for (const page of built.pages) {
    const target = join(outDir, page.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, page.content);
  }
  await writeFile(join(outDir, DOC_INDEX_PATH), built.index);
}

/** One navigation directory, as blocks that keep nested directories in place. */
async function packSection(
  contentRoot: string,
  language: DocumentationLocale,
  directory: string,
  label: string,
  generatedPages: ReadonlyMap<string, string>,
  packed: Set<string>,
): Promise<PackedSection> {
  const blocks: PackedBlock[] = [];
  // A section header titles the entries after it up to the next header, so the
  // index groups them under that heading the way the sidebar does.
  let current = blocks;
  for (const entry of readMetaEntries(join(contentRoot, directory))) {
    if (typeof entry !== 'string' && entry.type === 'section-header') {
      current = [];
      blocks.push({ kind: 'group', label: entry.label, blocks: current });
      continue;
    }
    if (typeof entry !== 'string' && entry.type === 'dir') {
      const child = await packSection(
        contentRoot,
        language,
        `${directory}/${entry.name}`,
        entry.label,
        generatedPages,
        packed,
      );
      current.push({ kind: 'group', label: child.label, blocks: child.blocks });
      continue;
    }
    const name = typeof entry === 'string' ? entry : entry.name;
    const path = `${directory}/${name}.md`;
    current.push({ kind: 'page', page: await readPage(contentRoot, language, path, generatedPages) });
    packed.add(path);
    // The sidebar lists only the generated reference index; its section pages follow it.
    if (path === FIELDS_INDEX_PAGE) {
      for (const sectionPath of [...generatedPages.keys()].filter(isConfigFieldSectionPage).sort()) {
        if (!packed.has(sectionPath)) {
          current.push({
            kind: 'page',
            page: await readPage(contentRoot, language, sectionPath, generatedPages),
          });
          packed.add(sectionPath);
        }
      }
    }
  }
  return { label, blocks };
}

async function readPage(
  contentRoot: string,
  language: DocumentationLocale,
  path: string,
  generatedPages: ReadonlyMap<string, string>,
): Promise<PackedPage> {
  resolveDocPath(path);
  const content = generatedPages.get(path);
  if (content !== undefined) {
    // Regenerated from the ConfigSchema the runtime validates: a Docker build
    // context has no scripts/docs/prepare.ts output to copy.
    return { path, content: rewritePublicLinks(content, path, language), ...parseFrontmatter(content, path) };
  }
  if (isGeneratedPage(path)) {
    throw new Error(`The generated-page registry has no page for ${path}`);
  }
  const text = await readFile(resolve(contentRoot, path), 'utf8').catch(() => {
    throw new Error(`Manual page listed in navigation does not exist: ${path}`);
  });
  return { path, content: rewritePublicLinks(text, path, language), ...parseFrontmatter(text, path) };
}

/** One downloadable example as a Markdown page that quotes the file verbatim. */
async function readExample(name: ExampleName, language: DocumentationLocale): Promise<PackedPage> {
  const source = await readFile(exampleSource(name), 'utf8');
  const text = MANUAL_TEXT[language];
  const { language: fenceLanguage } = EXAMPLE_DESCRIPTIONS[name];
  const longestFence = Math.max(2, ...[...source.matchAll(/`{3,}/g)].map((match) => match[0].length));
  const fence = '`'.repeat(longestFence + 1);
  const description = text.exampleDescription(name);
  const content = [
    `# ${name}`,
    '',
    text.exampleProse(name),
    '',
    `${fence}${fenceLanguage}`,
    source.endsWith('\n') ? source.slice(0, -1) : source,
    fence,
    '',
  ].join('\n');
  return { path: packedExamplePath(name), title: text.exampleTitle(name), description, content };
}

/** Markdown sources absent from navigation, which the pack still ships and indexes. */
async function listUnlistedPages(contentRoot: string, listed: ReadonlySet<string>): Promise<readonly string[]> {
  const files = (await readdir(contentRoot, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => relative(contentRoot, join(entry.parentPath, entry.name)).split(sep).join('/'));
  // Generated pages left on disk by scripts/docs/prepare.ts are packed fresh from the registry, never from disk.
  return files
    .filter((path) => path !== 'index.md' && !listed.has(path) && !isGeneratedPage(path))
    .sort((left, right) => left.localeCompare(right));
}

/** Removes documents left behind by a previous pack; only Markdown is generated here. */
async function removeStaleDocuments(outDir: string): Promise<void> {
  await mkdir(outDir, { recursive: true });
  for (const entry of await readdir(outDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.md')) {
      await rm(join(entry.parentPath, entry.name));
    }
  }
}

/** A frontmatter scalar: JSON quoting is decoded, a plain scalar is already the value. */
function parseFrontmatterValue(raw: string, label: string): string {
  const value = raw.trim();
  if (!value.startsWith('"')) {
    return value;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`Manual page has an invalid quoted frontmatter value: ${label}`);
  }
  if (typeof parsed !== 'string') {
    throw new Error(`Manual page has a non-string frontmatter value: ${label}`);
  }
  return parsed;
}

function parseFrontmatter(text: string, label: string): { title: string; description: string } {
  const lines = text.split('\n');
  if ((lines[0] ?? '').trim() !== '---') {
    throw new Error(`Manual page is missing frontmatter: ${label}`);
  }
  const closing = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (closing === -1) {
    throw new Error(`Manual page has unterminated frontmatter: ${label}`);
  }
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, closing)) {
    const separator = line.indexOf(':');
    if (separator <= 0) {
      throw new Error(`Manual page has an invalid frontmatter line: ${label}`);
    }
    fields[line.slice(0, separator).trim()] = parseFrontmatterValue(line.slice(separator + 1), label);
  }
  const title = fields.title ?? '';
  const description = fields.description ?? '';
  if (title.length === 0 || description.length === 0) {
    throw new Error(`Manual page frontmatter must declare title and description: ${label}`);
  }
  return { title, description };
}

function pageBlock(page: PackedPage): PackedBlock {
  return { kind: 'page', page };
}

/** Every page of a block tree, in reading order. */
function flattenBlocks(blocks: readonly PackedBlock[]): PackedPage[] {
  return blocks.flatMap((block) => (block.kind === 'page' ? [block.page] : flattenBlocks(block.blocks)));
}

/** The compact Markdown index the document tools return; navigation order is reading order. */
function renderIndex(options: {
  readonly text: ManualText;
  readonly sections: readonly PackedSection[];
  readonly rootPages: readonly PackedPage[];
}): string {
  const { text } = options;
  const total = options.sections.reduce((count, section) => count + flattenBlocks(section.blocks).length, 0);
  const lines = [
    `# ${text.indexTitle}`,
    '',
    text.indexDescription(total + options.rootPages.length),
    '',
    text.indexGuide,
    '',
    text.indexVersionNote,
    '',
  ];
  const blank = (): void => {
    if (lines[lines.length - 1] !== '') {
      lines.push('');
    }
  };
  const blocks = (entries: readonly PackedBlock[], depth: number): void => {
    const indent = '  '.repeat(depth - 1);
    for (const entry of entries) {
      if (entry.kind === 'page') {
        lines.push(`${indent}- [${entry.page.title}](${entry.page.path}): ${entry.page.description}`);
        continue;
      }
      // A nested navigation directory keeps its position and its own heading level.
      if (flattenBlocks(entry.blocks).length === 0) {
        continue;
      }
      blank();
      lines.push(`${'#'.repeat(2 + depth)} ${entry.label}`);
      blank();
      blocks(entry.blocks, depth + 1);
      blank();
    }
  };
  const section = (label: string, entries: readonly PackedBlock[]): void => {
    if (entries.length === 0) {
      return;
    }
    lines.push(`## ${label}`);
    blank();
    blocks(entries, 1);
    blank();
  };
  section(text.overviewLabel, options.rootPages.map(pageBlock));
  for (const entry of options.sections) {
    section(entry.label, entry.blocks);
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await packManual({ outDir: BUNDLED_MANUAL_DIR });
  console.log(`Packed ${result.documents.length} manual documents into ${result.outDir}`);
}
