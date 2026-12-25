import type { SecretInput } from '../../../admin-api/secret-input.ts';
import type { FileConfig, RawConfig } from '../../../platform/config/index.ts';
import type { ConfigEdit } from '../../../platform/config/write.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import {
  type BucketTimingField,
  type BucketTimingFields,
  bucketTimingEdits,
  parseBucketTiming,
} from '../connection-bucket.ts';
import { parseTokenValue } from '../connection-token.ts';
import { globalTriggerKeywordsEdits, parseTriggerKeywords } from '../participation-keywords.ts';

/** One validated `PATCH /api/<host>` body: every listed piece is optional, at least one is present. */
export interface ParsedConnectionPatch {
  /** Wrapped so a `null` token clear is distinguishable from an absent field. */
  readonly token?: { readonly input: SecretInput | null };
  readonly bucketTiming?: ReadonlyMap<BucketTimingField, number | null>;
  readonly triggerKeywords?: readonly string[];
  readonly processBotMessages?: boolean;
}

const PATCH_FIELDS = ['token', 'bucket_timing', 'trigger_keywords', 'process_bot_messages'] as const;

/**
 * Parses the whole combined body before anything touches the file or keychain:
 * any malformed part rejects the request as `400` with nothing written. Each
 * field uses the same validation as its single-field route.
 */
export function parseConnectionPatchBody(
  section: 'telegram' | 'discord',
  fields: BucketTimingFields,
  body: Record<string, unknown>,
): ParsedConnectionPatch {
  const keys = Object.keys(body);
  if (keys.length === 0) {
    throw new AdminQueryError('invalid_body', `Provide at least one field: ${PATCH_FIELDS.join(', ')}`);
  }
  for (const key of keys) {
    if (!(PATCH_FIELDS as readonly string[]).includes(key)) {
      throw new AdminQueryError('invalid_body', `Unknown field ${key}; expected any of ${PATCH_FIELDS.join(', ')}`);
    }
  }
  const parsed: {
    token?: { readonly input: SecretInput | null };
    bucketTiming?: ReadonlyMap<BucketTimingField, number | null>;
    triggerKeywords?: readonly string[];
    processBotMessages?: boolean;
  } = {};
  if (Object.hasOwn(body, 'token')) {
    parsed.token = { input: parseTokenValue(body.token) };
  }
  if (Object.hasOwn(body, 'bucket_timing')) {
    const timing = body.bucket_timing;
    if (typeof timing !== 'object' || timing === null || Array.isArray(timing)) {
      throw new AdminQueryError('invalid_body', 'bucket_timing must be an object');
    }
    parsed.bucketTiming = parseBucketTiming(section, fields, timing as Record<string, unknown>);
  }
  if (Object.hasOwn(body, 'trigger_keywords')) {
    parsed.triggerKeywords = parseTriggerKeywords(body.trigger_keywords);
  }
  if (Object.hasOwn(body, 'process_bot_messages')) {
    if (typeof body.process_bot_messages !== 'boolean') {
      throw new AdminQueryError('invalid_body', 'process_bot_messages must be a boolean');
    }
    parsed.processBotMessages = body.process_bot_messages;
  }
  return parsed;
}

/** The file edit for `process_bot_messages`; a value the file already resolves to writes nothing. */
export function processBotMessagesEdits(
  section: 'telegram' | 'discord',
  config: RawConfig,
  enabled: boolean,
): ConfigEdit[] {
  return config[section].process_bot_messages === enabled
    ? []
    : [{ path: [section, 'process_bot_messages'], value: enabled }];
}

/** The non-token edits one combined patch makes against the current file. */
export function connectionPatchEdits(input: {
  readonly section: 'telegram' | 'discord';
  readonly fields: BucketTimingFields;
  readonly file: FileConfig;
  readonly config: RawConfig;
  readonly parsed: ParsedConnectionPatch;
}): ConfigEdit[] {
  const { section, fields, file, config, parsed } = input;
  const edits: ConfigEdit[] = [];
  if (parsed.bucketTiming !== undefined) {
    edits.push(...bucketTimingEdits(section, fields, file[section], parsed.bucketTiming));
  }
  if (parsed.triggerKeywords !== undefined) {
    edits.push(...globalTriggerKeywordsEdits(section, file, parsed.triggerKeywords));
  }
  if (parsed.processBotMessages !== undefined) {
    edits.push(...processBotMessagesEdits(section, config, parsed.processBotMessages));
  }
  return edits;
}
