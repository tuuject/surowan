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

export interface KeywordSnapshot {
  readonly saved: readonly string[];
  readonly revision: string;
}

/**
 * Decides whether server props should replace the form's local snapshot.
 * A successful save marks the pre-save props revision as `superseded` so those
 * still-rendered props cannot undo the save before the query subscription
 * catches up. Any other revision clears `superseded`; genuine remote snapshots
 * are adopted only while the form has no pending normalized change and the
 * input contains no non-whitespace text.
 */
export function snapshotUpdate(input: {
  readonly saved: readonly string[];
  readonly revision: string;
  readonly baseline: KeywordSnapshot;
  readonly dirty: boolean;
  readonly draft: string;
  readonly superseded: string | null;
}): { readonly adopt: boolean; readonly superseded: string | null } {
  if (input.superseded !== null && input.revision === input.superseded) {
    return { adopt: false, superseded: input.superseded };
  }
  const changed = !sameKeywordList(input.saved, input.baseline.saved) || input.revision !== input.baseline.revision;
  if (!changed) {
    return { adopt: false, superseded: null };
  }
  const adopt = !input.dirty && input.draft.trim() === '';
  return { adopt, superseded: null };
}
