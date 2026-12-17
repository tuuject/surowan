import { describe, expect, test } from 'vitest';
import type { ParticipationWindow } from '@/lib/api/chats.ts';
import { buildParticipationPatch } from './participation-patch.ts';

const WINDOW: ParticipationWindow = { start: '09:00', end: '10:00' };
const OTHER: ParticipationWindow = { start: '11:00', end: '12:00' };

const base = {
  host: 'telegram' as const,
  globalSwitch: undefined,
  initialWindows: [] as readonly ParticipationWindow[],
  windows: [] as readonly ParticipationWindow[],
  initialKeywords: ['Wake'] as readonly string[],
  keywords: ['Wake'] as readonly string[],
};

describe('buildParticipationPatch sends only changed fields', () => {
  test('changing only keywords keeps inherited gating and local false switches untouched', () => {
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'none',
        mode: 'none',
        keywords: ['Wake', 'New'],
      }),
    ).toEqual({ trigger_keywords: ['Wake', 'New'] });
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'unrestricted',
        mode: 'unrestricted',
        globalSwitch: true,
        keywords: ['Wake', 'New'],
      }),
    ).toEqual({ trigger_keywords: ['Wake', 'New'] });
  });

  test('active_windows follows a mode change or an edited window list', () => {
    expect(buildParticipationPatch({ ...base, initialMode: 'unrestricted', mode: 'none' })).toEqual({
      active_windows: [],
    });
    expect(buildParticipationPatch({ ...base, initialMode: 'custom', mode: 'unrestricted' })).toEqual({
      active_windows: null,
    });
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'custom',
        mode: 'custom',
        initialWindows: [WINDOW],
        windows: [OTHER],
      }),
    ).toEqual({ active_windows: [OTHER] });
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'custom',
        mode: 'custom',
        initialWindows: [WINDOW],
        windows: [WINDOW],
      }),
    ).toBeNull();
  });

  test('non-custom final modes ignore retained window drafts unless the mode itself changed', () => {
    // unrestricted -> custom edit -> unrestricted: final selection is unchanged, so nothing is sent.
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'unrestricted',
        mode: 'unrestricted',
        initialWindows: [],
        windows: [OTHER],
      }),
    ).toBeNull();
    // none -> custom edit -> none: likewise close without sending.
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'none',
        mode: 'none',
        initialWindows: [],
        windows: [OTHER],
      }),
    ).toBeNull();
    // A keyword change in that scenario still sends only the keywords.
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'unrestricted',
        mode: 'unrestricted',
        initialWindows: [],
        windows: [OTHER],
        keywords: ['Wake', 'New'],
      }),
    ).toEqual({ trigger_keywords: ['Wake', 'New'] });
    // custom with edited windows still sends them.
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'custom',
        mode: 'custom',
        initialWindows: [WINDOW],
        windows: [OTHER],
      }),
    ).toEqual({ active_windows: [OTHER] });
  });

  test('explicit-only switch is sent only when ask mode is toggled, with the existing false/null rules', () => {
    expect(buildParticipationPatch({ ...base, initialMode: 'unrestricted', mode: 'ask' })).toEqual({
      ask_only: true,
    });
    expect(buildParticipationPatch({ ...base, host: 'discord', initialMode: 'unrestricted', mode: 'ask' })).toEqual({
      at_only: true,
    });
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'ask',
        mode: 'unrestricted',
        globalSwitch: true,
      }),
    ).toEqual({ active_windows: null, ask_only: false });
    expect(
      buildParticipationPatch({
        ...base,
        host: 'discord',
        initialMode: 'ask',
        mode: 'none',
        globalSwitch: false,
      }),
    ).toEqual({ active_windows: [], at_only: null });
    expect(
      buildParticipationPatch({
        ...base,
        initialMode: 'unrestricted',
        mode: 'unrestricted',
        globalSwitch: true,
      }),
    ).toBeNull();
  });
});
