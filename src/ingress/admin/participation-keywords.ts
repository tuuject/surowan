import type { FileConfig } from '../../platform/config/index.ts';
import type { ConfigEdit } from '../../platform/config/write.ts';
import { AdminQueryError } from '../../store/admin-query/common.ts';

/** The only body a global trigger-keyword write accepts. */
const TRIGGER_KEYWORDS_BODY = 'Expected { trigger_keywords: string[] | null }';

/**
 * Trims every keyword, rejects non-strings and empty entries, and removes
 * case-insensitive duplicates while keeping the first spelling. The runtime
 * matches keywords lower-cased, and the configuration schema rejects empty
 * strings and exact duplicates, so nothing this returns can fail `check-config`.
 */
export function normalizeTriggerKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new AdminQueryError(
      'invalid_body',
      'trigger_keywords must be an array of non-empty strings, or null to remove it',
    );
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new AdminQueryError('invalid_body', 'trigger_keywords must contain only strings');
    }
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      throw new AdminQueryError('invalid_body', 'trigger_keywords entries must not be empty');
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push(trimmed);
  }
  return normalized;
}

/** `null` and `[]` both remove the keywords; everything else is validated. */
export function parseTriggerKeywords(value: unknown): string[] {
  if (value === null) {
    return [];
  }
  return normalizeTriggerKeywords(value);
}

/** Parses the global route body: exactly `{ trigger_keywords: string[] | null }`. */
export function parseTriggerKeywordsBody(body: Record<string, unknown>): string[] {
  const keys = Object.keys(body);
  if (keys.length !== 1 || !Object.hasOwn(body, 'trigger_keywords')) {
    throw new AdminQueryError('invalid_body', TRIGGER_KEYWORDS_BODY);
  }
  return parseTriggerKeywords(body.trigger_keywords);
}

/**
 * Edits for a host's global `participation.trigger_keywords`. Only the keyword
 * field is written when other participation fields exist; removing the field
 * from a block that then has no keys removes the whole `participation` key,
 * because an empty object turns every Chat into trigger-only. Adding keywords
 * to an existing empty object also writes `active_windows: []` so the gate it
 * carried stays on instead of silently becoming unrestricted.
 */
export function globalTriggerKeywordsEdits(
  section: 'telegram' | 'discord',
  file: FileConfig,
  keywords: readonly string[],
): ConfigEdit[] {
  const participation = file[section]?.participation;
  const hasField = participation !== undefined && Object.hasOwn(participation, 'trigger_keywords');
  if (keywords.length === 0) {
    if (participation === undefined || !hasField) {
      return [];
    }
    const remaining = Object.keys(participation).filter((key) => key !== 'trigger_keywords');
    if (remaining.length === 0) {
      return [{ path: [section, 'participation'], value: undefined }];
    }
    return [{ path: [section, 'participation', 'trigger_keywords'], value: undefined }];
  }
  const current = participation?.trigger_keywords ?? [];
  const unchanged =
    hasField && current.length === keywords.length && current.every((value, index) => value === keywords[index]);
  if (unchanged) {
    return [];
  }
  if (participation !== undefined && Object.keys(participation).length === 0) {
    return [
      { path: [section, 'participation', 'active_windows'], value: [] },
      { path: [section, 'participation', 'trigger_keywords'], value: [...keywords] },
    ];
  }
  return [{ path: [section, 'participation', 'trigger_keywords'], value: [...keywords] }];
}
