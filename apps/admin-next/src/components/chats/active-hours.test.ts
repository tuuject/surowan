import { describe, expect, test } from 'vitest';
import { effectiveActiveHours, initialParticipationMode, unrestrictedHintKind } from './active-hours.ts';

describe('effectiveActiveHours mirrors runtime participation gating', () => {
  test('keywords alone leave the group unrestricted', () => {
    expect(effectiveActiveHours({ trigger_keywords: ['wake'] }, null).hours).toEqual({ kind: 'unrestricted' });
    expect(effectiveActiveHours(null, { trigger_keywords: ['wake'] }).hours).toEqual({ kind: 'unrestricted' });
  });

  test('windows (including an empty list), attention and the empty object gate', () => {
    expect(effectiveActiveHours({ active_windows: [] }, null).hours).toEqual({ kind: 'triggerOnly' });
    expect(effectiveActiveHours({}, null).hours).toEqual({ kind: 'triggerOnly' });
    expect(effectiveActiveHours({ attention_window_seconds: 60 }, null).hours).toEqual({ kind: 'triggerOnly' });
    expect(effectiveActiveHours({ active_windows: [{ start: '09:00', end: '10:00' }] }, null).hours).toMatchObject({
      kind: 'windows',
    });
  });

  test('explicit-only modes win over schedules and keywords', () => {
    expect(effectiveActiveHours({ ask_only: true, trigger_keywords: ['wake'] }, null).hours).toEqual({
      kind: 'askOnly',
    });
    expect(effectiveActiveHours({ at_only: true, active_windows: [] }, null).hours).toEqual({ kind: 'atOnly' });
  });

  test('only global keywords with no gate anywhere has source default, but a local false stays chat', () => {
    expect(effectiveActiveHours(null, { trigger_keywords: ['wake'] })).toEqual({
      hours: { kind: 'unrestricted' },
      source: 'default',
    });
    expect(effectiveActiveHours({ trigger_keywords: ['wake'] }, null).source).toBe('chat');
    expect(effectiveActiveHours({ ask_only: false }, { ask_only: true }).source).toBe('chat');
  });

  test('initialParticipationMode describes this Chat own override, not the inherited global gate', () => {
    expect(initialParticipationMode({}, null)).toBe('none');
    expect(initialParticipationMode({ active_windows: [] }, null)).toBe('none');
    expect(initialParticipationMode({ ask_only: true, trigger_keywords: ['wake'] }, null)).toBe('ask');
    expect(initialParticipationMode(null, { active_windows: [{ start: '09:00', end: '10:00' }] })).toBe('unrestricted');
    expect(initialParticipationMode({}, { active_windows: [{ start: '09:00', end: '10:00' }] })).toBe('unrestricted');
    expect(initialParticipationMode({ active_windows: [{ start: '09:00', end: '10:00' }] }, null)).toBe('custom');
    expect(initialParticipationMode(null, { trigger_keywords: ['wake'] })).toBe('unrestricted');
    expect(initialParticipationMode(null, { attention_window_seconds: 120 })).toBe('unrestricted');
    expect(initialParticipationMode({ trigger_keywords: ['wake'] }, { attention_window_seconds: 120 })).toBe(
      'unrestricted',
    );
    expect(initialParticipationMode({ ask_only: false }, { attention_window_seconds: 120 })).toBe('unrestricted');
    expect(
      initialParticipationMode(
        { attention_window_seconds: 60 },
        { active_windows: [{ start: '09:00', end: '10:00' }] },
      ),
    ).toBe('unrestricted');
  });

  test('unrestrictedHintKind distinguishes an ungated global, global periods and a global gate without periods', () => {
    expect(unrestrictedHintKind(null)).toBe('default');
    expect(unrestrictedHintKind({ trigger_keywords: ['wake'] })).toBe('default');
    expect(unrestrictedHintKind({ active_windows: [{ start: '09:00', end: '10:00' }] })).toBe('globalWindows');
    expect(unrestrictedHintKind({ attention_window_seconds: 120 })).toBe('globalGate');
    expect(unrestrictedHintKind({})).toBe('globalGate');
    expect(unrestrictedHintKind({ active_windows: [] })).toBe('globalGate');
  });
});
