import type Compile from 'typebox/compile';
import type { FileConfig, RawConfig } from '../../platform/config/index.ts';
import type { ConfigEdit } from '../../platform/config/write.ts';
import { AdminQueryError } from '../../store/admin-query/common.ts';

export type BucketTimingField = 'bucket_window_seconds' | 'bucket_max_seconds' | 'bucket_bump_seconds';

/** Each host's timing schema; only the window is required in the section. */
export type BucketTimingFields = Readonly<
  Record<BucketTimingField, { readonly validator: ReturnType<typeof Compile>; readonly absent?: number }>
>;

type BucketTimingSource = Pick<RawConfig['telegram'], BucketTimingField>;

/**
 * The three `<section>.bucket_*` fields as the panel edits them. An absent
 * ceiling is `null` — it follows the window, whatever the window becomes —
 * and an absent bump is the `0` it means.
 */
export function bucketTimingValues(section: BucketTimingSource) {
  return {
    bucket_window_seconds: section.bucket_window_seconds,
    bucket_max_seconds: section.bucket_max_seconds ?? null,
    bucket_bump_seconds: section.bucket_bump_seconds ?? 0,
  };
}

function isBucketTimingField(fields: BucketTimingFields, key: string): key is BucketTimingField {
  return Object.hasOwn(fields, key);
}

/**
 * Parses `{ bucket_window_seconds?, bucket_max_seconds?, bucket_bump_seconds? }`.
 * `null` removes an optional field; the window cannot be removed. Ranges come
 * from the configuration schema, and cross-field rules (the ceiling covers the
 * window, the idle grace covers the ceiling) are checked on the whole file.
 */
export function parseBucketTiming(
  section: 'telegram' | 'discord',
  fields: BucketTimingFields,
  body: Record<string, unknown>,
): ReadonlyMap<BucketTimingField, number | null> {
  const entries = Object.entries(body);
  if (entries.length === 0) {
    throw new AdminQueryError('invalid_body', 'Provide at least one bucket timing field');
  }
  const parsed = new Map<BucketTimingField, number | null>();
  for (const [key, value] of entries) {
    if (!isBucketTimingField(fields, key)) {
      throw new AdminQueryError(
        'invalid_body',
        `Unknown field ${key}; expected bucket_window_seconds, bucket_max_seconds or bucket_bump_seconds`,
      );
    }
    if (value === null && key !== 'bucket_window_seconds') {
      parsed.set(key, null);
      continue;
    }
    if (typeof value !== 'number' || !fields[key].validator.Check(value)) {
      throw new AdminQueryError(
        'invalid_bucket_timing',
        key === 'bucket_window_seconds'
          ? `${section}.bucket_window_seconds must be an integer from 0 to 300`
          : `${section}.${key} must be an integer from 0 to 300, or null to remove it`,
      );
    }
    parsed.set(key, value);
  }
  return parsed;
}

/**
 * The file edits a timing write makes. A value the file already holds, or an
 * optional field set to what its absence already means, is skipped, so a write
 * that changes nothing leaves the file alone.
 */
export function bucketTimingEdits(
  section: 'telegram' | 'discord',
  fields: BucketTimingFields,
  file: FileConfig['telegram'] | FileConfig['discord'] | undefined,
  values: ReadonlyMap<BucketTimingField, number | null>,
): ConfigEdit[] {
  const edits: ConfigEdit[] = [];
  for (const [key, value] of values) {
    const current = file?.[key];
    const unchanged = current === undefined ? value === null || value === fields[key].absent : current === value;
    if (!unchanged) {
      edits.push({ path: [section, key], value: value ?? undefined });
    }
  }
  return edits;
}
