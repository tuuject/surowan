/**
 * Prompt-reference helpers for the image workspace. The prompt text is the
 * single source of truth for which assets a generation references: picking an
 * asset inserts its `{{prompt:<id>}}` or `{{image:<id>}}` token, and this module
 * parses that text back for rendering and removal. Malformed text never throws
 * here — the resolve preview and the server report it instead.
 */

/** The two kinds of asset a prompt can reference; each scans its own tokens. */
export type RefKind = 'prompt' | 'image';

const REFERENCE = /\{\{(prompt|image):([0-9a-fA-F-]{36})\}\}/g;

export interface RefSpan {
  readonly kind: RefKind;
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

/** Every `{{prompt:<id>}}` / `{{image:<id>}}` span in the text, in order. */
export function scanRefs(text: string): readonly RefSpan[] {
  const spans: RefSpan[] = [];
  REFERENCE.lastIndex = 0;
  let match = REFERENCE.exec(text);
  while (match !== null) {
    const kind = match[1] === 'prompt' ? 'prompt' : 'image';
    const id = match[2]?.toLowerCase();
    if (id !== undefined) {
      spans.push({ kind, id, start: match.index, end: REFERENCE.lastIndex });
    }
    match = REFERENCE.exec(text);
  }
  return spans;
}

/** Distinct referenced ids of one kind, in order of first appearance. */
export function referencedIds(text: string, kind: RefKind): readonly string[] {
  const ids: string[] = [];
  for (const span of scanRefs(text)) {
    if (span.kind === kind && !ids.includes(span.id)) {
      ids.push(span.id);
    }
  }
  return ids;
}

/** The token the pickers insert for one asset. */
export function refToken(kind: RefKind, id: string): string {
  return `{{${kind}:${id}}}`;
}

/** Removes every token of one asset from the text, from the end backwards. */
export function removeRefTokens(text: string, kind: RefKind, id: string): string {
  const target = id.toLowerCase();
  let result = text;
  for (const span of [...scanRefs(text)].reverse()) {
    if (span.kind === kind && span.id === target) {
      result = result.slice(0, span.start) + result.slice(span.end);
    }
  }
  return result;
}

/**
 * The prompt text that reproduces a past generation's reference images in the
 * editor: the authored prompt, then a `{{image:<id>}}` token on its own line for
 * every image the model received that the prompt does not already name inline,
 * in the order the model received them. Inline images come first in that order,
 * so the resulting token order equals the order the model saw ("图 N").
 */
export function seedPromptWithImages(authoredPrompt: string, imageIds: readonly string[]): string {
  const present = new Set(referencedIds(authoredPrompt, 'image'));
  const missing: string[] = [];
  for (const id of imageIds) {
    const key = id.toLowerCase();
    if (!present.has(key)) {
      present.add(key);
      missing.push(refToken('image', id));
    }
  }
  if (missing.length === 0) {
    return authoredPrompt;
  }
  const head = authoredPrompt.trimEnd();
  return head === '' ? missing.join('\n') : `${head}\n${missing.join('\n')}`;
}
