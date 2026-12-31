/**
 * Prints one released version's section of CHANGELOG.md, which becomes the notes
 * of its GitHub Release.
 *
 * Usage: node scripts/release-notes.ts [vX.Y.Z]
 *
 * Without an argument it reads the tag from GITHUB_REF_NAME. It exits non-zero
 * for a tag that is not exactly vX.Y.Z and for a version without a written
 * section, so the tag workflows run it before they publish anything. It imports
 * no dependency: the workflows call it without installing any.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface ChangelogSection {
  /** `Unreleased` or `X.Y.Z`. */
  readonly name: string;
  /** Absent for `Unreleased`. */
  readonly date: string | undefined;
  /** Markdown under the heading, without the link definitions at the end of the file. */
  readonly body: string;
}

const CHANGELOG = new URL('../CHANGELOG.md', import.meta.url);
const VERSION = String.raw`(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)`;
const TAG = new RegExp(`^v(${VERSION})$`);
const HEADING = new RegExp(String.raw`^## \[(?:(Unreleased)\]|(${VERSION})\] - (\d{4}-\d{2}-\d{2})(?: \[YANKED\])?)$`);
/** `[1.2.3]: https://…`: the target of a version heading, not part of any section. */
const VERSION_LINK = new RegExp(String.raw`^\[(Unreleased|${VERSION})\]: (\S+)$`);

/** The sections in file order. Throws on a level-two heading of any other shape. */
export function changelogSections(changelog: string): ChangelogSection[] {
  const sections: { name: string; date: string | undefined; lines: string[] }[] = [];
  for (const line of changelog.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      const heading = HEADING.exec(line);
      const name = heading?.[1] ?? heading?.[2];
      if (name === undefined) {
        throw new Error(`CHANGELOG.md: expected "## [Unreleased]" or "## [X.Y.Z] - YYYY-MM-DD", got "${line}"`);
      }
      sections.push({ name, date: heading?.[3], lines: [] });
    } else if (!VERSION_LINK.test(line)) {
      sections.at(-1)?.lines.push(line);
    }
  }
  return sections.map(({ name, date, lines }) => ({ name, date, body: lines.join('\n').trim() }));
}

/** Link targets of the version headings, by section name. */
export function changelogLinks(changelog: string): Map<string, string> {
  return new Map(
    changelog.split(/\r?\n/).flatMap((line) => {
      const link = VERSION_LINK.exec(line);
      return link === null ? [] : [[link[1] ?? '', link[2] ?? ''] as const];
    }),
  );
}

export function releaseNotes(changelog: string, tag: string): string {
  const version = TAG.exec(tag)?.[1];
  if (version === undefined) {
    throw new Error(`a release tag must be exactly vX.Y.Z, got "${tag}"`);
  }
  const section = changelogSections(changelog).find(({ name }) => name === version);
  if (section === undefined) {
    throw new Error(`CHANGELOG.md has no "## [${version}] - YYYY-MM-DD" section`);
  }
  if (section.body === '') {
    throw new Error(`CHANGELOG.md: the section of ${version} is empty`);
  }
  return section.body;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? '';
  process.stdout.write(`${releaseNotes(readFileSync(CHANGELOG, 'utf8'), tag)}\n`);
}
