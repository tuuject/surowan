import { describe, expect, test } from 'vitest';
import { keywordsWithPending, mergeKeywords, sameKeywordList } from './trigger-keywords.ts';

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
