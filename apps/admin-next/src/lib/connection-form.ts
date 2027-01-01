import type { BucketTiming, BucketTimingUpdate, ConnectionPatch } from './api/connection.ts';
import type { DiscordView } from './api/discord.ts';
import type { SecretInput, SecretSource } from './api/keychain.ts';
import type { TelegramView } from './api/telegram.ts';
import type { ChatHost } from './host.ts';
import {
  initialSecretDraft,
  namesCurrentEntry,
  type SecretDraft,
  secretNameInvalid,
  secretValueOf,
} from './secret-draft.ts';
import { keywordsWithPending, sameKeywordList } from './trigger-keywords.ts';

/** Same bounds as the configuration schema; the server still validates the whole file. */
export const BUCKET_TIMING_MAX_SECONDS = 300;

export type BucketTimingKey = keyof BucketTiming;
export type BucketTimingDraft = Readonly<Record<BucketTimingKey, string>>;

export interface ConnectionBaseline {
  readonly revision: string;
  readonly sectionPresent: boolean;
  readonly tokenConfigured: boolean;
  readonly tokenSource: SecretSource;
  readonly bucketTiming: BucketTiming;
  readonly triggerKeywords: readonly string[];
  readonly processBotMessages: boolean;
}

export interface ConnectionDraft {
  readonly token: SecretDraft;
  readonly tokenRemove: boolean;
  readonly bucketTiming: BucketTimingDraft;
  readonly triggerKeywords: readonly string[];
  readonly keywordInput: string;
  readonly processBotMessages: boolean;
}

export type TokenDraftError = 'nameInvalid' | 'nameReserved' | 'invalidToken' | 'entryMissing';
export type BucketTimingDraftError = 'integer' | 'range' | 'belowWindow';

export interface ConnectionParse {
  readonly changes: ConnectionPatch;
  readonly changeCount: number;
  readonly errors: {
    readonly token?: TokenDraftError;
    readonly bucketTiming: Partial<Record<BucketTimingKey, BucketTimingDraftError>>;
  };
  readonly invalid: boolean;
  /** The draft asks to clear the token; the page confirms before submitting. */
  readonly tokenRemoval: boolean;
  readonly discardable: boolean;
  /** True when leaving would lose an edit: a change to save, or an input that does not parse yet. */
  readonly unsaved: boolean;
  /** True when a poll may replace baseline and draft without losing user input. */
  readonly adoptable: boolean;
  readonly sections: {
    readonly token: { readonly changed: boolean; readonly invalid: boolean };
    readonly bucketTiming: { readonly changed: boolean; readonly invalid: boolean };
    readonly triggerKeywords: { readonly changed: boolean; readonly invalid: boolean };
    readonly botMessages: { readonly changed: boolean; readonly invalid: boolean };
  };
}

const BUCKET_KEYS: readonly BucketTimingKey[] = ['bucket_window_seconds', 'bucket_max_seconds', 'bucket_bump_seconds'];

/** Whether a connection view (Telegram or Discord) carries its host section. */
export function connectionSectionPresent(view: TelegramView | DiscordView): boolean {
  return 'telegram_section_present' in view ? view.telegram_section_present : view.discord_section_present;
}

export function baselineOf(view: TelegramView | DiscordView): ConnectionBaseline {
  return {
    revision: view.revision,
    sectionPresent: connectionSectionPresent(view),
    tokenConfigured: view.token_configured,
    tokenSource: view.token_source ?? null,
    bucketTiming: view.bucket_timing.saved,
    triggerKeywords: view.trigger_keywords.saved,
    processBotMessages: view.process_bot_messages.saved,
  };
}

function bucketDraftOf(timing: BucketTiming): BucketTimingDraft {
  return {
    bucket_window_seconds: String(timing.bucket_window_seconds),
    bucket_max_seconds: timing.bucket_max_seconds === null ? '' : String(timing.bucket_max_seconds),
    bucket_bump_seconds: String(timing.bucket_bump_seconds),
  };
}

/** A draft equal to the baseline snapshot: untouched token, timing, keywords and bot policy. */
export function freshDraftOf(baseline: ConnectionBaseline, host: ChatHost): ConnectionDraft {
  return {
    token: initialSecretDraft(baseline.tokenSource, host),
    tokenRemove: false,
    bucketTiming: bucketDraftOf(baseline.bucketTiming),
    triggerKeywords: baseline.triggerKeywords,
    keywordInput: '',
    processBotMessages: baseline.processBotMessages,
  };
}

function sourceKey(source: SecretSource): string {
  if (source === null) {
    return 'none';
  }
  if (source.kind === 'entry') {
    return `entry:${source.name}`;
  }
  if (source.kind === 'env') {
    return `env:${source.env}`;
  }
  return 'command';
}

function sameTiming(left: BucketTiming, right: BucketTiming): boolean {
  return (
    left.bucket_window_seconds === right.bucket_window_seconds &&
    left.bucket_max_seconds === right.bucket_max_seconds &&
    left.bucket_bump_seconds === right.bucket_bump_seconds
  );
}

export function sameConnectionBaseline(left: ConnectionBaseline, right: ConnectionBaseline): boolean {
  return (
    left.revision === right.revision &&
    left.sectionPresent === right.sectionPresent &&
    left.tokenConfigured === right.tokenConfigured &&
    sourceKey(left.tokenSource) === sourceKey(right.tokenSource) &&
    sameTiming(left.bucketTiming, right.bucketTiming) &&
    sameKeywordList(left.triggerKeywords, right.triggerKeywords) &&
    left.processBotMessages === right.processBotMessages
  );
}

function sameSecretDraft(left: SecretDraft, right: SecretDraft): boolean {
  if (left.mode !== right.mode) {
    return false;
  }
  if (left.mode === 'new' && right.mode === 'new') {
    return left.value === right.value && left.name === right.name;
  }
  if (left.mode === 'entry' && right.mode === 'entry') {
    return left.entry === right.entry;
  }
  return left.mode === 'external' && right.mode === 'external';
}

function parseSeconds(text: string, nullable: boolean): number | null | BucketTimingDraftError {
  const trimmed = text.trim();
  if (trimmed === '') {
    return nullable ? null : 'integer';
  }
  if (!/^\d+$/.test(trimmed)) {
    return 'integer';
  }
  const value = Number(trimmed);
  return value > BUCKET_TIMING_MAX_SECONDS ? 'range' : value;
}

/** Mirrors the server's plaintext token rule so an obviously rejected value never makes a round trip. */
function secretInputInvalid(value: SecretInput): boolean {
  if (typeof value === 'object' && value !== null && !('value' in value)) {
    return false;
  }
  const text = typeof value === 'string' ? value : value.value;
  return text.length === 0 || text.length > 4_096 || /\s/u.test(text) || /\p{Cc}/u.test(text);
}

const RESERVED_TOKEN_ENTRY_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

/** Entry names the server refuses because they are keys of every object. */
export function reservedTokenEntryName(draft: SecretDraft): boolean {
  return draft.mode === 'new' && RESERVED_TOKEN_ENTRY_NAMES.has(draft.name);
}

/**
 * Splits one page's draft into the PATCH body and the per-section flags. Only
 * valid differences from the baseline enter the body; invalid inputs still
 * flag their section, disable saving and stay discardable.
 */
export function parseConnectionDraft(input: {
  readonly host: ChatHost;
  readonly baseline: ConnectionBaseline;
  readonly draft: ConnectionDraft;
  /** Whether the live connection is stopped by a configuration error (token retry). */
  readonly configError: boolean;
  /** Loaded keychain entry names; `undefined` until the list has been read. */
  readonly availableEntries?: readonly string[];
}): ConnectionParse {
  const { host, baseline, draft, configError, availableEntries } = input;
  const changes: {
    token?: SecretInput | null;
    bucket_timing?: BucketTimingUpdate;
    trigger_keywords?: readonly string[];
    process_bot_messages?: boolean;
  } = {};

  let tokenError: TokenDraftError | undefined;
  let tokenRequest: SecretInput | null | undefined;
  const tokenRemoval = draft.tokenRemove && baseline.tokenConfigured;
  const currentEntrySelected = namesCurrentEntry(draft.token, baseline.tokenSource);
  const sendsEntryReference = draft.token.mode === 'entry' && (currentEntrySelected ? configError : true);
  if (draft.tokenRemove) {
    if (tokenRemoval) {
      tokenRequest = null;
    }
  } else if (
    sendsEntryReference &&
    draft.token.mode === 'entry' &&
    draft.token.entry.length > 0 &&
    availableEntries !== undefined &&
    !availableEntries.includes(draft.token.entry)
  ) {
    tokenError = 'entryMissing';
  } else if (secretNameInvalid(draft.token)) {
    tokenError = 'nameInvalid';
  } else if (reservedTokenEntryName(draft.token)) {
    tokenError = 'nameReserved';
  } else if (!currentEntrySelected || configError) {
    // Selecting the current entry is only a save request when retrying a configuration error.
    const value = secretValueOf(draft.token, host);
    if (value !== null) {
      if (secretInputInvalid(value)) {
        tokenError = 'invalidToken';
      } else {
        tokenRequest = value;
      }
    }
  }
  const tokenChanged = tokenRequest !== undefined;
  if (tokenRequest !== undefined) {
    changes.token = tokenRequest;
  }

  const bucketErrors: Partial<Record<BucketTimingKey, BucketTimingDraftError>> = {};
  const bucketChanges: Record<string, number | null> = {};
  const bucketValues: Partial<Record<BucketTimingKey, number | null>> = {};
  for (const key of BUCKET_KEYS) {
    const parsed = parseSeconds(draft.bucketTiming[key], key === 'bucket_max_seconds');
    if (typeof parsed === 'string') {
      bucketErrors[key] = parsed;
      continue;
    }
    bucketValues[key] = parsed;
    if (parsed !== baseline.bucketTiming[key]) {
      bucketChanges[key] = parsed;
    }
  }
  const window = bucketValues.bucket_window_seconds;
  const max = bucketValues.bucket_max_seconds;
  if (typeof window === 'number' && typeof max === 'number' && max < window) {
    bucketErrors.bucket_max_seconds = 'belowWindow';
  }
  const bucketChanged = Object.keys(bucketChanges).length > 0;
  if (bucketChanged) {
    changes.bucket_timing = bucketChanges as BucketTimingUpdate;
  }

  const effectiveKeywords = keywordsWithPending(draft.triggerKeywords, draft.keywordInput);
  const keywordChanged = !sameKeywordList(effectiveKeywords, baseline.triggerKeywords);
  if (keywordChanged) {
    changes.trigger_keywords = effectiveKeywords;
  }

  const botMessagesChanged = draft.processBotMessages !== baseline.processBotMessages;
  if (botMessagesChanged) {
    changes.process_bot_messages = draft.processBotMessages;
  }

  const tokenInvalid = tokenError !== undefined;
  const bucketInvalid = Object.keys(bucketErrors).length > 0;
  const invalid = tokenInvalid || bucketInvalid;
  const changeCount =
    (tokenChanged ? 1 : 0) +
    Object.keys(bucketChanges).length +
    (keywordChanged ? 1 : 0) +
    (botMessagesChanged ? 1 : 0);

  const initialToken = initialSecretDraft(baseline.tokenSource, host);
  const neutralCurrentEntry = !draft.tokenRemove && currentEntrySelected && !configError;
  const tokenRawDirty = draft.tokenRemove || (!neutralCurrentEntry && !sameSecretDraft(draft.token, initialToken));
  const initialBucket = bucketDraftOf(baseline.bucketTiming);
  const bucketRawDirty = BUCKET_KEYS.some((key) => draft.bucketTiming[key] !== initialBucket[key]);
  const keywordRawDirty =
    draft.keywordInput !== '' || !sameKeywordList(draft.triggerKeywords, baseline.triggerKeywords);
  const botRawDirty = draft.processBotMessages !== baseline.processBotMessages;

  const rawDirty = tokenRawDirty || bucketRawDirty || keywordRawDirty || botRawDirty;
  return {
    changes,
    changeCount,
    errors: {
      ...(tokenError === undefined ? {} : { token: tokenError }),
      bucketTiming: bucketErrors,
    },
    invalid,
    tokenRemoval,
    discardable: rawDirty || invalid,
    unsaved: changeCount > 0 || (invalid && rawDirty),
    adoptable: !(rawDirty || invalid),
    sections: {
      token: { changed: tokenChanged, invalid: tokenInvalid },
      bucketTiming: { changed: bucketChanged, invalid: bucketInvalid },
      triggerKeywords: { changed: keywordChanged, invalid: false },
      botMessages: { changed: botMessagesChanged, invalid: false },
    },
  };
}

/**
 * Decides whether a polled snapshot replaces the form's baseline. A clean form
 * follows the new snapshot (including a revision moved by an unrelated config
 * edit elsewhere); a dirty one keeps its baseline so a save still carries the
 * revision it actually started from. A pre-save props revision that arrives
 * after our own save is ignored until a genuinely different snapshot appears.
 */
export function connectionSnapshotUpdate(input: {
  readonly incoming: ConnectionBaseline;
  readonly baseline: ConnectionBaseline;
  readonly superseded: string | null;
  readonly clean: boolean;
}): { readonly adopt: boolean; readonly superseded: string | null } {
  if (input.superseded !== null && input.incoming.revision === input.superseded) {
    return { adopt: false, superseded: input.superseded };
  }
  const changed = !sameConnectionBaseline(input.incoming, input.baseline);
  if (!changed) {
    return { adopt: false, superseded: null };
  }
  return { adopt: input.clean, superseded: null };
}
