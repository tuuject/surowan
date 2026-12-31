import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rcompare } from 'semver';
import { describe, expect, it } from 'vitest';
import { changelogLinks, changelogSections, releaseNotes } from '../../scripts/release-notes.ts';

const REPOSITORY = 'https://github.com/tuuject/surowan';
const script = fileURLToPath(new URL('../../scripts/release-notes.ts', import.meta.url));

const sample = `# Changelog

Intro.

## [Unreleased]

### 新增内容

- Not released yet

## [1.10.0] - 2026-02-03

### 修正内容

- Fixed [a thing][1]

[1]: https://example.com/1

## [1.1.0] - 2026-01-02 [YANKED]

First.

[Unreleased]: ${REPOSITORY}/compare/v1.10.0...develop
[1.10.0]: ${REPOSITORY}/compare/v1.1.0...v1.10.0
[1.1.0]: ${REPOSITORY}/releases/tag/v1.1.0
`;

describe('release notes', () => {
  it('returns exactly the section of the tagged version', () => {
    expect(releaseNotes(sample, 'v1.10.0')).toBe('### 修正内容\n\n- Fixed [a thing][1]\n\n[1]: https://example.com/1');
    // The last section ends before the version links, not at the end of the file.
    expect(releaseNotes(sample, 'v1.1.0')).toBe('First.');
    expect(releaseNotes(sample.replaceAll('\n', '\r\n'), 'v1.1.0')).toBe('First.');
  });

  it.each(['1.10.0', 'v1.10', 'v1.10.0-alpha.1', 'v01.1.0', 'v0.0.0-next-20260101000000', 'Unreleased', ''])(
    'rejects the tag %j',
    (tag) => {
      expect(() => releaseNotes(sample, tag)).toThrow('must be exactly vX.Y.Z');
    },
  );

  it('rejects a version that has no section or an empty one', () => {
    expect(() => releaseNotes(sample, 'v1.0.0')).toThrow('has no "## [1.0.0] - YYYY-MM-DD" section');
    expect(() => releaseNotes('## [2.0.0] - 2026-01-02\n\n## [1.0.0] - 2026-01-01\n\nText', 'v2.0.0')).toThrow(
      'the section of 2.0.0 is empty',
    );
  });

  it.each(['## 1.0.0 - 2026-01-01', '## [1.0.0]', '## [1.0.0] - 2026/01/01', '## Notes'])(
    'rejects the heading %j',
    (heading) => {
      expect(() => changelogSections(`${heading}\n\nText\n`)).toThrow('CHANGELOG.md: expected');
    },
  );

  it('prints the notes of the tag in the environment, and only an error when there are none', () => {
    const run = (tag: string) =>
      spawnSync(process.execPath, [script], { env: { ...process.env, GITHUB_REF_NAME: tag }, encoding: 'utf8' });
    const released = run('v0.1.0');
    expect(released.status, released.stderr).toBe(0);
    expect(released.stdout).toContain('### 新增内容');
    const missing = run('v0.0.1');
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toBe('');
  });
});

describe('CHANGELOG.md', () => {
  const changelog = readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8');
  const [unreleased, ...released] = changelogSections(changelog);
  const versions = released.map(({ name }) => name);

  it('starts with Unreleased, then lists every version once, newest first', () => {
    expect(unreleased?.name).toBe('Unreleased');
    expect(versions).toEqual([...new Set(versions)].sort(rcompare));
    const dates = released.map(({ date }) => date ?? '');
    expect(dates).toEqual([...dates].sort().reverse());
    expect(dates.filter((date) => new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)).toEqual([]);
  });

  it('describes every released version and groups changes by the Keep a Changelog types', () => {
    expect(released.filter(({ body }) => body === '').map(({ name }) => name)).toEqual([]);
    // Added, Changed, Deprecated, Removed, Fixed, Security.
    const types = ['新增内容', '修改内容', '弃用内容', '移除内容', '修正内容', '安全更新'];
    const headings = [...changelog.matchAll(/^###+ (.*)$/gm)].map((match) => match[1] ?? '');
    expect(headings.filter((heading) => !types.includes(heading))).toEqual([]);
  });

  it('links every heading to its comparison with the version before it', () => {
    const expected = versions.map((version, index) => {
      const previous = versions[index + 1];
      const path = previous === undefined ? `releases/tag/v${version}` : `compare/v${previous}...v${version}`;
      return [version, `${REPOSITORY}/${path}`];
    });
    expect([...changelogLinks(changelog)]).toEqual([
      ['Unreleased', `${REPOSITORY}/compare/v${versions[0]}...develop`],
      ...expected,
    ]);
  });
});
