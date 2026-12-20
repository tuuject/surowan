/** Same list, same order and spelling: the comparison the writers use to omit unchanged values. */
export function sameKeywordList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((keyword, index) => keyword === right[index]);
}

/**
 * The list the form would save: a non-empty pending input is appended with the
 * same trim and case-insensitive duplicate rules as the Add button.
 */
export function keywordsWithPending(keywords: readonly string[], draft: string): readonly string[] {
  const trimmed = draft.trim();
  if (trimmed === '') {
    return keywords;
  }
  const key = trimmed.toLowerCase();
  return keywords.some((keyword) => keyword.toLowerCase() === key) ? keywords : [...keywords, trimmed];
}

/**
 * Merges global and Chat keywords the way the runtime does: lower-case
 * de-duplication keeping the first spelling. The source is `chat` only when
 * the Chat actually contributes at least one keyword the global list does not.
 */
export function mergeKeywords(
  globalKeywords: readonly string[],
  chatKeywords: readonly string[],
): { readonly keywords: readonly string[]; readonly source: 'chat' | 'global' } {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const keyword of [...globalKeywords, ...chatKeywords]) {
    const key = keyword.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    keywords.push(keyword);
  }
  const globalKeys = new Set(globalKeywords.map((keyword) => keyword.toLowerCase()));
  const chatContributes = chatKeywords.some((keyword) => !globalKeys.has(keyword.toLowerCase()));
  return { keywords, source: chatContributes ? 'chat' : 'global' };
}
