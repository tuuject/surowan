import { describe, expect, test } from 'vitest';
import type { DiscordView } from './api/discord.ts';
import type { TelegramView } from './api/telegram.ts';
import {
  baselineOf,
  type ConnectionBaseline,
  type ConnectionDraft,
  connectionSnapshotUpdate,
  freshDraftOf,
  parseConnectionDraft,
  reservedTokenEntryName,
} from './connection-form.ts';

const baseline: ConnectionBaseline = {
  revision: 'r0',
  sectionPresent: true,
  tokenConfigured: true,
  tokenSource: { kind: 'entry', name: 'telegram' },
  bucketTiming: { bucket_window_seconds: 15, bucket_max_seconds: null, bucket_bump_seconds: 0 },
  triggerKeywords: ['Wake'],
  processBotMessages: false,
};

function draft(edits: Partial<ConnectionDraft> = {}): ConnectionDraft {
  return { ...freshDraftOf(baseline, 'telegram'), ...edits };
}

function parse(
  edits: Partial<ConnectionDraft> = {},
  configError = false,
  base: ConnectionBaseline = baseline,
  availableEntries?: readonly string[],
) {
  return parseConnectionDraft({
    host: 'telegram',
    baseline: base,
    draft: draft(edits),
    configError,
    ...(availableEntries === undefined ? {} : { availableEntries }),
  });
}

describe('connection baseline and draft snapshots', () => {
  test('baselineOf reads both host views and the fresh draft mirrors it', () => {
    const telegram = {
      revision: 'r1',
      telegram_section_present: true,
      token_configured: true,
      token_source: { kind: 'entry', name: 'telegram' },
      status: { status: 'disabled', since: '2026-01-01T00:00:00.000Z' },
      bucket_timing: {
        saved: { bucket_window_seconds: 10, bucket_max_seconds: 60, bucket_bump_seconds: 5 },
        active: { bucket_window_seconds: 10, bucket_max_seconds: 60, bucket_bump_seconds: 5 },
      },
      process_bot_messages: { saved: true, active: true },
      trigger_keywords: { saved: ['Wake'], active: ['Wake'] },
    } satisfies TelegramView;
    const discord = {
      revision: 'r2',
      discord_section_present: false,
      token_configured: false,
      status: { status: 'disabled', since: '2026-01-01T00:00:00.000Z' },
      bucket_timing: {
        saved: { bucket_window_seconds: 15, bucket_max_seconds: null, bucket_bump_seconds: 0 },
        active: { bucket_window_seconds: 15, bucket_max_seconds: null, bucket_bump_seconds: 0 },
      },
      process_bot_messages: { saved: false, active: false },
      trigger_keywords: { saved: [], active: [] },
    } satisfies DiscordView;
    expect(baselineOf(telegram)).toMatchObject({
      revision: 'r1',
      sectionPresent: true,
      tokenConfigured: true,
      tokenSource: { kind: 'entry', name: 'telegram' },
      bucketTiming: { bucket_window_seconds: 10, bucket_max_seconds: 60, bucket_bump_seconds: 5 },
      triggerKeywords: ['Wake'],
      processBotMessages: true,
    });
    expect(baselineOf(discord)).toMatchObject({ revision: 'r2', sectionPresent: false, tokenConfigured: false });
    expect(freshDraftOf(baseline, 'telegram')).toEqual({
      token: { mode: 'new', value: '', name: 'telegram' },
      tokenRemove: false,
      bucketTiming: { bucket_window_seconds: '15', bucket_max_seconds: '', bucket_bump_seconds: '0' },
      triggerKeywords: ['Wake'],
      keywordInput: '',
      processBotMessages: false,
    });
  });

  test('a clean form follows a new snapshot while a dirty one keeps its baseline and draft', () => {
    const next = { ...baseline, revision: 'r1', bucketTiming: { ...baseline.bucketTiming, bucket_max_seconds: 30 } };
    expect(connectionSnapshotUpdate({ incoming: next, baseline, superseded: null, clean: true })).toEqual({
      adopt: true,
      superseded: null,
    });
    expect(connectionSnapshotUpdate({ incoming: next, baseline, superseded: null, clean: false })).toEqual({
      adopt: false,
      superseded: null,
    });
    // Revision-only moves also follow, so an unrelated config edit advances the If-Match.
    expect(
      connectionSnapshotUpdate({
        incoming: { ...baseline, revision: 'r2' },
        baseline,
        superseded: null,
        clean: true,
      }),
    ).toEqual({ adopt: true, superseded: null });
    expect(connectionSnapshotUpdate({ incoming: baseline, baseline, superseded: null, clean: true })).toEqual({
      adopt: false,
      superseded: null,
    });
  });

  test('pre-save props are ignored until a different revision arrives', () => {
    const saved = { ...baseline, revision: 'r1' };
    expect(connectionSnapshotUpdate({ incoming: baseline, baseline: saved, superseded: 'r0', clean: true })).toEqual({
      adopt: false,
      superseded: 'r0',
    });
    expect(connectionSnapshotUpdate({ incoming: saved, baseline: saved, superseded: 'r0', clean: true })).toEqual({
      adopt: false,
      superseded: null,
    });
    // A genuine remote snapshot that returns to earlier content is adopted once clean.
    expect(connectionSnapshotUpdate({ incoming: baseline, baseline, superseded: null, clean: true })).toEqual({
      adopt: false,
      superseded: null,
    });
  });
});

describe('connection draft validation and patch body', () => {
  test('an untouched draft has no changes and stays adoptable', () => {
    const parsed = parse();
    expect(parsed.changes).toEqual({});
    expect(parsed.changeCount).toBe(0);
    expect(parsed.invalid).toBe(false);
    expect(parsed.discardable).toBe(false);
    expect(parsed.adoptable).toBe(true);
    expect(parsed.sections).toEqual({
      token: { changed: false, invalid: false },
      bucketTiming: { changed: false, invalid: false },
      triggerKeywords: { changed: false, invalid: false },
      botMessages: { changed: false, invalid: false },
    });
  });

  test('naming the current entry is a retry only on a configuration error', () => {
    const selected = { token: { mode: 'entry', entry: 'telegram' } } as const;
    expect(parse(selected)).toMatchObject({
      changes: {},
      changeCount: 0,
      discardable: false,
      adoptable: true,
      sections: { token: { changed: false, invalid: false } },
    });
    expect(parse(selected, true)).toMatchObject({
      changes: { token: { entry: 'telegram' } },
      changeCount: 1,
      discardable: true,
      adoptable: false,
      sections: { token: { changed: true, invalid: false } },
    });
  });

  test('typing a token or choosing another entry counts as one change; external sources do not', () => {
    expect(parse({ token: { mode: 'new', value: 'tok', name: 'custom' } }).changes).toEqual({
      token: { value: 'tok', name: 'custom' },
    });
    expect(parse({ token: { mode: 'new', value: 'tok', name: 'telegram' } }).changes).toEqual({ token: 'tok' });
    expect(parse({ token: { mode: 'entry', entry: 'spare' } }).changes).toEqual({ token: { entry: 'spare' } });
    const external: ConnectionBaseline = { ...baseline, tokenSource: { kind: 'env', env: 'TG_TOKEN' } };
    expect(parse({}, false, external).changes).toEqual({});
    expect(parse({ token: { mode: 'external' } }, false, external).changes).toEqual({});
    expect(parse({ token: { mode: 'new', value: 'fresh', name: 'telegram' } }, false, external).changes).toEqual({
      token: 'fresh',
    });
  });

  test('invalid token values and entry names flag the token section without entering the patch', () => {
    for (const value of ['has space', 'tab\there', 'x'.repeat(4_097)]) {
      const parsed = parse({ token: { mode: 'new', value, name: 'telegram' } });
      expect(parsed.errors.token).toBe('invalidToken');
      expect(parsed.invalid).toBe(true);
      expect(parsed.changes).toEqual({});
      expect(parsed.discardable).toBe(true);
      expect(parsed.sections.token).toEqual({ changed: false, invalid: true });
    }
    expect(parse({ token: { mode: 'new', value: 'x'.repeat(4_096), name: 'telegram' } }).errors.token).toBeUndefined();
    expect(parse({ token: { mode: 'new', value: 'tok', name: 'bad name!' } }).errors.token).toBe('nameInvalid');
    expect(parse({ token: { mode: 'entry', entry: '' } }).errors.token).toBeUndefined();
  });

  test('token removal is a draft change with token:null and can be undone', () => {
    const removing = parse({ tokenRemove: true });
    expect(removing).toMatchObject({
      changes: { token: null },
      changeCount: 1,
      tokenRemoval: true,
      discardable: true,
      sections: { token: { changed: true, invalid: false } },
    });
    expect(parse({ tokenRemove: true }, false, { ...baseline, tokenConfigured: false }).changes).toEqual({});
    expect(parse({ tokenRemove: false }).changes).toEqual({});
  });

  test('bucket timing validates ranges and cross-field bounds, sending only changed fields', () => {
    const parsed = parse({
      bucketTiming: { bucket_window_seconds: '15', bucket_max_seconds: '60', bucket_bump_seconds: '5' },
    });
    expect(parsed.changes).toEqual({ bucket_timing: { bucket_max_seconds: 60, bucket_bump_seconds: 5 } });
    expect(parsed.changeCount).toBe(2);
    expect(parsed.sections.bucketTiming).toEqual({ changed: true, invalid: false });

    const nullableBase: ConnectionBaseline = {
      ...baseline,
      bucketTiming: { bucket_window_seconds: 15, bucket_max_seconds: 60, bucket_bump_seconds: 0 },
    };
    expect(
      parse({ bucketTiming: { ...draft().bucketTiming, bucket_max_seconds: '' } }, false, nullableBase).changes,
    ).toEqual({ bucket_timing: { bucket_max_seconds: null } });
    expect(parse({ bucketTiming: { ...draft().bucketTiming, bucket_max_seconds: '' } }).changes).toEqual({});

    const below = parse({
      bucketTiming: { bucket_window_seconds: '30', bucket_max_seconds: '20', bucket_bump_seconds: '0' },
    });
    expect(below.errors.bucketTiming.bucket_max_seconds).toBe('belowWindow');
    expect(below.invalid).toBe(true);
    expect(below.discardable).toBe(true);
    expect(below.adoptable).toBe(false);

    expect(
      parse({ bucketTiming: { bucket_window_seconds: 'abc', bucket_max_seconds: '', bucket_bump_seconds: '1.5' } })
        .errors.bucketTiming,
    ).toEqual({ bucket_window_seconds: 'integer', bucket_bump_seconds: 'integer' });
    expect(
      parse({ bucketTiming: { bucket_window_seconds: '301', bucket_max_seconds: '', bucket_bump_seconds: '' } }).errors
        .bucketTiming,
    ).toEqual({ bucket_window_seconds: 'range', bucket_bump_seconds: 'integer' });
  });

  test('trigger keywords include a pending input, ignore duplicates and clear with an empty array', () => {
    expect(parse({ triggerKeywords: ['Wake', 'UP'] }).changes).toEqual({ trigger_keywords: ['Wake', 'UP'] });
    expect(parse({ keywordInput: 'UP' }).changes).toEqual({ trigger_keywords: ['Wake', 'UP'] });
    const duplicate = parse({ keywordInput: 'wake' });
    expect(duplicate.changes).toEqual({});
    expect(duplicate.changeCount).toBe(0);
    expect(duplicate.discardable).toBe(true);
    expect(duplicate.adoptable).toBe(false);
    expect(parse({ triggerKeywords: [] }).changes).toEqual({ trigger_keywords: [] });
    expect(parse({ keywordInput: '   ' }).adoptable).toBe(false);
  });

  test('bot messages switch and combined sections produce one patch body with a count per item', () => {
    expect(parse({ processBotMessages: true }).changes).toEqual({ process_bot_messages: true });
    const combined = parse({
      token: { mode: 'new', value: 'fresh-token', name: 'telegram' },
      bucketTiming: { bucket_window_seconds: '10', bucket_max_seconds: '60', bucket_bump_seconds: '0' },
      triggerKeywords: ['Wake', 'UP'],
      processBotMessages: true,
    });
    expect(combined.changes).toEqual({
      token: 'fresh-token',
      bucket_timing: { bucket_window_seconds: 10, bucket_max_seconds: 60 },
      trigger_keywords: ['Wake', 'UP'],
      process_bot_messages: true,
    });
    expect(combined.changeCount).toBe(5);
    expect(combined.sections).toEqual({
      token: { changed: true, invalid: false },
      bucketTiming: { changed: true, invalid: false },
      triggerKeywords: { changed: true, invalid: false },
      botMessages: { changed: true, invalid: false },
    });
    expect(combined.adoptable).toBe(false);
  });
});

describe('edits that leaving the page would lose', () => {
  test('a change to save and an input that does not parse yet both count', () => {
    expect(parse({ processBotMessages: true }).unsaved).toBe(true);
    expect(parse({ tokenRemove: true }).unsaved).toBe(true);
    expect(parse({ token: { mode: 'new', value: 'has space', name: 'telegram' } }).unsaved).toBe(true);
    expect(parse({ bucketTiming: { ...draft().bucketTiming, bucket_window_seconds: 'abc' } }).unsaved).toBe(true);
  });

  test('an untouched form and text that changes nothing do not', () => {
    expect(parse().unsaved).toBe(false);
    expect(parse({ keywordInput: '   ' }).unsaved).toBe(false);
    expect(parse({ bucketTiming: { ...draft().bucketTiming, bucket_window_seconds: '15 ' } }).unsaved).toBe(false);
    // The stored timing itself is out of range: the form is invalid, but nobody edited it.
    const broken: ConnectionBaseline = {
      ...baseline,
      bucketTiming: { ...baseline.bucketTiming, bucket_window_seconds: 999 },
    };
    const parsed = parse({ bucketTiming: { ...draft().bucketTiming, bucket_window_seconds: '999' } }, false, broken);
    expect(parsed.invalid).toBe(true);
    expect(parsed.unsaved).toBe(false);
  });
});

describe('connection draft safety against polls', () => {
  test('raw edits that are not saveable still block adopting a polled revision', () => {
    const cases = [
      parse({ token: { mode: 'new', value: '', name: 'custom-entry' } }),
      parse({ token: { mode: 'entry', entry: '' } }),
      parse({ bucketTiming: { bucket_window_seconds: '15 ', bucket_max_seconds: '', bucket_bump_seconds: '0' } }),
      parse({ keywordInput: '   ' }),
    ];
    for (const parsed of cases) {
      expect(parsed.changeCount).toBe(0);
      expect(parsed.invalid).toBe(false);
      expect(parsed.discardable).toBe(true);
      expect(parsed.adoptable).toBe(false);
    }
    const nameOnly = parse({ token: { mode: 'new', value: '', name: 'custom-entry' } });
    const next: ConnectionBaseline = { ...baseline, revision: 'r1' };
    expect(
      connectionSnapshotUpdate({
        incoming: next,
        baseline,
        superseded: null,
        clean: nameOnly.adoptable,
      }),
    ).toEqual({ adopt: false, superseded: null });
  });

  test('reserved entry names are flagged like the server and never enter the patch', () => {
    for (const name of ['__proto__', 'constructor', 'prototype']) {
      const draftToken = { mode: 'new', value: 'fresh-token', name } as const;
      expect(reservedTokenEntryName(draftToken)).toBe(true);
      const parsed = parse({ token: draftToken });
      expect(parsed.errors.token).toBe('nameReserved');
      expect(parsed.invalid).toBe(true);
      expect(parsed.changes).toEqual({});
      expect(parsed.sections.token).toEqual({ changed: false, invalid: true });
    }
    expect(reservedTokenEntryName({ mode: 'new', value: 'fresh-token', name: 'custom' })).toBe(false);
  });

  test('a selected keychain entry deleted after selection is invalid when the list is loaded', () => {
    const selected = parse({ token: { mode: 'entry', entry: 'deleted-entry' } }, false, baseline, ['telegram']);
    expect(selected.errors.token).toBe('entryMissing');
    expect(selected.invalid).toBe(true);
    expect(selected.changes).toEqual({});
    expect(selected.sections.token).toEqual({ changed: false, invalid: true });
    expect(parse({ token: { mode: 'entry', entry: 'deleted-entry' } }).errors.token).toBeUndefined();
    const present = parse({ token: { mode: 'entry', entry: 'deleted-entry' } }, false, baseline, [
      'telegram',
      'deleted-entry',
    ]);
    expect(present.errors.token).toBeUndefined();
    expect(present.changes).toEqual({ token: { entry: 'deleted-entry' } });
  });

  test('the current healthy entry is not validated against a stale keychain list', () => {
    const current = { token: { mode: 'entry', entry: 'telegram' } } as const;
    const stale = parse(current, false, baseline, ['other-entry']);
    expect(stale.errors.token).toBeUndefined();
    expect(stale.invalid).toBe(false);
    expect(stale.changes).toEqual({});
    // A retry after a configuration error does send the reference, so it is checked.
    expect(parse(current, true, baseline, ['other-entry']).errors.token).toBe('entryMissing');
    expect(parse(current, true, baseline, ['telegram']).errors.token).toBeUndefined();
  });
});
