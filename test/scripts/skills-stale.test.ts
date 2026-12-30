import { describe, expect, it } from 'vitest';
import { lockedCommits, recordedCommits, staleSkills } from '../../scripts/skills-stale.ts';

const LOCK = JSON.stringify({
  skills: {
    'tuu-create-feature': { commit: 'bbb', ref: 'v0.7.0', source: 'tuuject/skills', sourceType: 'github', via: '.' },
    'tuu-write-devlog': { commit: 'bbb', ref: 'v0.7.0', source: 'tuuject/skills', sourceType: 'github', via: '.' },
    'surowan-client': { computedHash: 'abc', source: './skills', sourceType: 'local' },
    'added-by-hand': { commit: 'ccc', source: 'someone/skills', sourceType: 'github' },
    '../outside': { commit: 'ddd', source: 'someone/skills', sourceType: 'github', via: '.' },
  },
});

describe('lockedCommits', () => {
  it('lists only the skills that sync installed from a git source', () => {
    expect(lockedCommits(LOCK)).toEqual({ 'tuu-create-feature': 'bbb', 'tuu-write-devlog': 'bbb' });
  });

  it('is empty for a lock without skills', () => {
    expect(lockedCommits('{}')).toEqual({});
  });
});

describe('recordedCommits', () => {
  it('reads a record', () => {
    expect(recordedCommits('{"tuu-create-feature":"aaa"}')).toEqual({ 'tuu-create-feature': 'aaa' });
  });

  it('counts a missing, broken or misshapen record as no record', () => {
    expect(recordedCommits(undefined)).toEqual({});
    expect(recordedCommits('{')).toEqual({});
    expect(recordedCommits('["aaa"]')).toEqual({});
    expect(recordedCommits('{"tuu-create-feature":1}')).toEqual({});
  });
});

describe('staleSkills', () => {
  const locked = { 'tuu-create-feature': 'bbb', 'tuu-write-devlog': 'bbb' };

  it('names installed skills that were synced at another commit', () => {
    const recorded = { 'tuu-create-feature': 'aaa', 'tuu-write-devlog': 'aaa' };
    expect(staleSkills(locked, recorded, () => true)).toEqual(['tuu-create-feature', 'tuu-write-devlog']);
  });

  it('names every installed skill when there is no record', () => {
    expect(staleSkills(locked, {}, () => true)).toEqual(['tuu-create-feature', 'tuu-write-devlog']);
  });

  it('keeps skills synced at the locked commit', () => {
    expect(staleSkills(locked, { ...locked }, () => true)).toEqual([]);
  });

  it('skips skills that are not installed', () => {
    expect(staleSkills(locked, {}, (name) => name === 'tuu-write-devlog')).toEqual(['tuu-write-devlog']);
  });
});
