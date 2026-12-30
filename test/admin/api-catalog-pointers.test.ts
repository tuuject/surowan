/**
 * The documentation pointers of the API catalog. A pointer has to lead somewhere
 * the caller can actually read: the entry that documents request bodies is the
 * hand-written reference, and every declared section resolves through the same
 * Help Center lookup a client performs.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { packManual } from '../../scripts/manual-prepare.ts';
import { catalogAssignment, catalogDocumentation } from '../../src/ingress/admin/catalog/assignment.ts';
import { catalogSpecs } from '../../src/ingress/admin/catalog/index.ts';
import {
  CATALOG_GROUPS,
  CATALOG_PAGE_HAND_WRITTEN,
  CATALOG_PAGE_PATHS,
  catalogGroup,
} from '../../src/ingress/admin/catalog/pages/index.ts';
import { type DocsCatalog, loadDocsCatalog } from '../../src/ingress/admin/mcp/docs/index.ts';
import { docsRead } from '../../src/ingress/admin/mcp/docs/read.ts';
import { loadSkillCatalog, SKILL_ROOT } from '../../src/ingress/admin/mcp/skills.ts';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true })));
});

let manualRoot: Promise<string> | undefined;

/** The packed bilingual manual, built once, so pointer ids and sections can be checked against it. */
function packedManual(): Promise<string> {
  manualRoot ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), 'surowan-catalog-manual-'));
    directories.push(root);
    await packManual({ outDir: root });
    return root;
  })();
  return manualRoot;
}

test('every documentation pointer names a manual page that the packed manual really has', async () => {
  const catalog = await loadDocsCatalog({
    skillCatalog: await loadSkillCatalog(SKILL_ROOT),
    manualRoot: await packedManual(),
  });
  const assignment = catalogAssignment();
  const referenceIds = new Set<string>();
  let withBody = 0;
  for (const spec of catalogSpecs()) {
    const documentation = catalogDocumentation(spec.command);
    expect(documentation, spec.command).not.toBeNull();
    expect(assignment.get(spec.command)?.group, spec.command).toBe(documentation?.group);
    for (const page of documentation!.pages) {
      expect(catalog.documents.has(page.id), `${spec.command}: ${page.id}`).toBe(true);
      // A declared section is one the Help Center can actually read: the same
      // lookup the CLI performs resolves it, so a title that drifted fails here
      // instead of returning `Unknown section` to the caller.
      if (page.section !== null) {
        const section = page.section;
        expect(() => docsRead(catalog, { id: page.id, section }), `${spec.command}: ${section}`).not.toThrow();
      }
      if (page.kind === 'reference') {
        referenceIds.add(page.id);
      }
    }
    // Every route has both kinds: the reference that documents its fields, and
    // the route table that lists it.
    expect(
      documentation!.pages.map((page) => page.kind),
      spec.command,
    ).toEqual(expect.arrayContaining(['reference', 'route-table']));
    // Per locale the reference comes first: that is the entry a caller acts on.
    for (const locale of ['zh', 'en'] as const) {
      const kinds = documentation!.pages.filter((page) => page.locale === locale).map((page) => page.kind);
      expect(kinds[0], `${spec.command}: ${locale}`).toBe('reference');
      expect(kinds.at(-1), `${spec.command}: ${locale}`).toBe('route-table');
    }
    if (spec.body === true || spec.body === 'optional' || spec.fixedBody !== undefined) {
      withBody += 1;
      // A body is documented on the hand-written page, never on the generated one.
      expect(
        documentation!.pages.filter((page) => page.kind === 'reference').map((page) => page.id),
        spec.command,
      ).not.toEqual(expect.arrayContaining([expect.stringContaining('/endpoints-')]));
    }
  }
  expect(withBody).toBeGreaterThan(50);
  // The reference pages are the hand-written ones, in both locales.
  // The session page's own commands are all auth or api-keys routes, so no
  // catalog command points at its conventions page; the groups are still
  // checked below, because a declared section must be readable either way.
  expect([...referenceIds].sort()).toEqual([
    'manual/en/developer/http/audit.md',
    'manual/en/developer/http/configuration.md',
    'manual/en/developer/http/data.md',
    'manual/en/developer/http/interface.md',
    'manual/en/developer/http/playground-images.md',
    'manual/zh/developer/http/audit.md',
    'manual/zh/developer/http/configuration.md',
    'manual/zh/developer/http/data.md',
    'manual/zh/developer/http/interface.md',
    'manual/zh/developer/http/playground-images.md',
  ]);
});

test('every declared reference section is readable in the packed manual, in both locales', async () => {
  const catalog = await loadDocsCatalog({
    skillCatalog: await loadSkillCatalog(SKILL_ROOT),
    manualRoot: await packedManual(),
  });
  let declared = 0;
  for (const group of CATALOG_GROUPS) {
    const generated = CATALOG_PAGE_PATHS[group.page];
    const directory = generated.slice(0, generated.lastIndexOf('/'));
    for (const locale of ['zh', 'en'] as const) {
      const id = `manual/${locale}/${directory}/${CATALOG_PAGE_HAND_WRITTEN[group.page]}`;
      expect(catalog.documents.has(id), `${group.id}: ${id}`).toBe(true);
      for (const section of group.reference[locale]) {
        declared += 1;
        expect(() => docsRead(catalog, { id, section }), `${group.id}: ${locale}: ${section}`).not.toThrow();
      }
    }
  }
  expect(declared).toBeGreaterThan(50);
});

/**
 * The path a manual page uses for a route. A `:name` placeholder is written as
 * itself for a free-text or decimal segment (`/api/invocations/:id`), and every
 * enum value is spelled out for a closed set (`/api/prompts/global`), because
 * that is how the pages name the route.
 */
function pathVariants(
  path: string,
  positionals: readonly { name: string; kind: string; values?: readonly string[] }[],
): string[] {
  const parts = path.split('/');
  let variants = ['/api'];
  for (const part of parts) {
    if (!part.startsWith(':')) {
      variants = variants.map((variant) => `${variant}/${part}`);
      continue;
    }
    const arg = positionals.find((entry) => entry.name === part.slice(1));
    const spellings = arg?.kind === 'enum' ? (arg.values ?? []) : [part];
    variants = variants.flatMap((variant) => spellings.map((spelling) => `${variant}/${spelling}`));
  }
  return variants;
}

test('every body route is named on the hand-written page its pointer leads to', async () => {
  const catalog: DocsCatalog = await loadDocsCatalog({
    skillCatalog: await loadSkillCatalog(SKILL_ROOT),
    manualRoot: await packedManual(),
  });
  const missing: string[] = [];
  let checked = 0;
  for (const spec of catalogSpecs()) {
    if (spec.body !== true && spec.body !== 'optional' && spec.fixedBody === undefined) {
      continue;
    }
    const reference = catalogDocumentation(spec.command)?.pages.find(
      (page) => page.kind === 'reference' && page.locale === 'en',
    );
    expect(reference, spec.command).toBeDefined();
    const text = catalog.documents.get(reference!.id)?.text ?? '';
    const variants = pathVariants(spec.path, spec.positional ?? []);
    checked += 1;
    if (!variants.some((variant) => text.includes(`${spec.method} ${variant}`))) {
      missing.push(`${spec.command} (${spec.method} ${variants.join(' | ')}) -> ${reference!.id}`);
    }
  }
  expect(checked).toBeGreaterThan(50);
  expect(missing, 'a body route whose fields are not documented on its reference page').toEqual([]);
});

test('a pointer reaches the sections the route needs, not only its own group', () => {
  const sections = (group: string, locale: 'zh' | 'en') => catalogGroup(group)?.reference[locale] ?? [];
  // The server protocol version and the display form are documented on the same page as
  // the catalog, under sections of their own.
  expect(sections('interface', 'en')).toEqual(
    expect.arrayContaining(['The server protocol version', 'Catalog', 'Help Center', 'Human-readable output']),
  );
  expect(sections('interface', 'zh')).toEqual(expect.arrayContaining(['服务端协议版本', '人类可读输出']));
  // `context message image` is documented under the media heading, not the
  // messages one, so the group points at both.
  expect(sections('messages', 'en')).toEqual(expect.arrayContaining(['Media and exports']));
  expect(sections('messages', 'zh')).toEqual(expect.arrayContaining(['媒体与导出']));
});
