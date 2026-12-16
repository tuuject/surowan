import type { ParticipationWindow } from '../../lib/api/chats.ts';
import type { ChatHost } from '../../lib/host.ts';
import { sameKeywordList } from '../../lib/trigger-keywords.ts';
import type { ParticipationMode } from './active-hours.ts';

export interface ParticipationPatch {
  readonly active_windows?: readonly ParticipationWindow[] | null;
  readonly trigger_keywords?: readonly string[];
  readonly ask_only?: boolean | null;
  readonly at_only?: boolean | null;
}

function sameWindows(left: readonly ParticipationWindow[], right: readonly ParticipationWindow[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Builds the minimal patch for the participation dialog: only fields whose
 * final value differs from the opening state are sent, so an untouched global
 * inheritance or local false switch is never rewritten. Returns null when the
 * save would change nothing.
 */
export function buildParticipationPatch(input: {
  readonly host: ChatHost;
  readonly initialMode: ParticipationMode;
  readonly mode: ParticipationMode;
  readonly globalSwitch: boolean | undefined;
  readonly initialWindows: readonly ParticipationWindow[];
  readonly windows: readonly ParticipationWindow[];
  readonly initialKeywords: readonly string[];
  readonly keywords: readonly string[];
}): ParticipationPatch | null {
  const patch: {
    active_windows?: readonly ParticipationWindow[] | null;
    trigger_keywords?: readonly string[];
    ask_only?: boolean | null;
    at_only?: boolean | null;
  } = {};
  const modeChanged = input.mode !== input.initialMode;
  const windowsChanged = !sameWindows(input.windows, input.initialWindows);
  if (input.mode !== 'ask' && (modeChanged || (input.mode === 'custom' && windowsChanged))) {
    patch.active_windows = input.mode === 'unrestricted' ? null : input.mode === 'none' ? [] : input.windows;
  }
  const wasAsk = input.initialMode === 'ask';
  const isAsk = input.mode === 'ask';
  if (wasAsk !== isAsk) {
    const only = isAsk ? true : input.globalSwitch === true ? false : null;
    if (input.host === 'discord') {
      patch.at_only = only;
    } else {
      patch.ask_only = only;
    }
  }
  if (!sameKeywordList(input.keywords, input.initialKeywords)) {
    patch.trigger_keywords = input.keywords;
  }
  return Object.keys(patch).length === 0 ? null : patch;
}
