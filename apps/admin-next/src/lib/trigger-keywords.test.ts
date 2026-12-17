import { describe, expect, test } from 'vitest';
import { keywordsWithPending, mergeKeywords, sameKeywordList, snapshotUpdate } from './trigger-keywords.ts';

describe('trigger keyword helpers', () => {
  test('keywordsWithPending trims, appends new entries and ignores case-insensitive duplicates', () => {
    const keywords = ['Wake'];
    expect(keywordsWithPending(keywords, '  New ')).toEqual(['Wake', 'New']);
    expect(keywordsWithPending(keywords, '   ')).toBe(keywords);
    expect(keywordsWithPending(keywords, 'wake')).toBe(keywords);
    expect(keywordsWithPending([], 'wake')).toEqual(['wake']);
  });

  test('sameKeywordList compares length, order and spelling', () => {
    expect(sameKeywordList(['Wake', 'Up'], ['Wake', 'Up'])).toBe(true);
    expect(sameKeywordList(['Wake'], ['wake'])).toBe(false);
    expect(sameKeywordList(['Wake'], ['Wake', 'Up'])).toBe(false);
  });

  test('mergeKeywords de-duplicates case-insensitively keeping the first spelling and the Chat source', () => {
    expect(mergeKeywords(['Wake'], ['wake'])).toEqual({ keywords: ['Wake'], source: 'global' });
    expect(mergeKeywords(['Wake'], ['local', 'LOCAL'])).toEqual({ keywords: ['Wake', 'local'], source: 'chat' });
    expect(mergeKeywords(['Wake', 'WARN'], ['warn', 'local'])).toEqual({
      keywords: ['Wake', 'WARN', 'local'],
      source: 'chat',
    });
    expect(mergeKeywords(['Wake'], [])).toEqual({ keywords: ['Wake'], source: 'global' });
  });
});

describe('snapshotUpdate handles save-superseded props and pending drafts', () => {
  test('ignores still-rendered pre-save props and clears once another revision arrives', () => {
    const baseline = { saved: ['B'], revision: 'r1' };
    expect(
      snapshotUpdate({
        saved: ['A'],
        revision: 'r0',
        baseline,
        dirty: false,
        draft: '',
        superseded: 'r0',
      }),
    ).toEqual({ adopt: false, superseded: 'r0' });
    expect(
      snapshotUpdate({
        saved: ['B'],
        revision: 'r1',
        baseline,
        dirty: false,
        draft: '',
        superseded: 'r0',
      }),
    ).toEqual({ adopt: false, superseded: null });
    // A clean form still adopts a genuine remote change that returns to earlier content.
    expect(
      snapshotUpdate({
        saved: ['A'],
        revision: 'r0',
        baseline,
        dirty: false,
        draft: '',
        superseded: null,
      }),
    ).toEqual({ adopt: true, superseded: null });
  });

  test('keeps dirty drafts pinned but adopts remote snapshots only when clean with no pending input', () => {
    const baseline = { saved: ['Wake'], revision: 'r0' };
    expect(
      snapshotUpdate({
        saved: ['Remote'],
        revision: 'r1',
        baseline,
        dirty: true,
        draft: '',
        superseded: null,
      }),
    ).toEqual({ adopt: false, superseded: null });
    // A duplicate pending word is normalized-clean but must not be erased by a poll.
    expect(
      snapshotUpdate({
        saved: [],
        revision: 'r1',
        baseline,
        dirty: false,
        draft: 'wake',
        superseded: null,
      }),
    ).toEqual({ adopt: false, superseded: null });
    expect(
      snapshotUpdate({
        saved: [],
        revision: 'r1',
        baseline,
        dirty: false,
        draft: '',
        superseded: null,
      }),
    ).toEqual({ adopt: true, superseded: null });
    expect(
      snapshotUpdate({
        saved: [],
        revision: 'r1',
        baseline,
        dirty: false,
        draft: '   ',
        superseded: null,
      }),
    ).toEqual({ adopt: true, superseded: null });
  });
});
