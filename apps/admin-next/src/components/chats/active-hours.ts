import type { ParticipationView, ParticipationWindow } from '@/lib/api/chats.ts';

export type ActiveHours =
  | { readonly kind: 'unrestricted' }
  | { readonly kind: 'askOnly' }
  | { readonly kind: 'atOnly' }
  | { readonly kind: 'triggerOnly' }
  | { readonly kind: 'windows'; readonly windows: readonly ParticipationWindow[] };

/**
 * Mirrors the runtime's `compileParticipation`: active_windows (including an
 * empty list), attention_window_seconds or the empty participation object turn
 * the schedule gate on. Trigger keywords do not gate; they are direct triggers
 * in every non-explicit mode.
 */
function scheduled(value: ParticipationView | null): boolean {
  return (
    value !== null &&
    (Object.keys(value).length === 0 ||
      value.active_windows !== undefined ||
      value.attention_window_seconds !== undefined)
  );
}

/**
 * The schedule a group runs on, resolved like the runtime does: ask-only (a
 * Discord channel's `at_only`) wins, no gate anywhere leaves the group
 * unrestricted (keywords alone included), and Chat windows replace the global
 * list wholesale (an empty list means trigger only).
 */
export function effectiveActiveHours(
  chat: ParticipationView | null,
  global: ParticipationView | null,
): { readonly hours: ActiveHours; readonly source: 'chat' | 'global' | 'default' } {
  if (chat === null && global === null) {
    return { hours: { kind: 'unrestricted' }, source: 'default' };
  }
  if (chat?.ask_only ?? global?.ask_only ?? false) {
    return { hours: { kind: 'askOnly' }, source: chat?.ask_only === undefined ? 'global' : 'chat' };
  }
  if (chat?.at_only ?? global?.at_only ?? false) {
    return { hours: { kind: 'atOnly' }, source: chat?.at_only === undefined ? 'global' : 'chat' };
  }
  if (!scheduled(chat) && !scheduled(global)) {
    return { hours: { kind: 'unrestricted' }, source: chat === null ? 'default' : 'chat' };
  }
  const windows = chat?.active_windows ?? global?.active_windows ?? [];
  const chatOwnsWindows = chat?.active_windows !== undefined;
  const globalOwnsWindows = global?.active_windows !== undefined;
  const chatDoesNotGate = !scheduled(chat);
  let source: 'chat' | 'global' | 'default';
  if (chatOwnsWindows) {
    source = 'chat';
  } else if (globalOwnsWindows || chatDoesNotGate) {
    source = 'global';
  } else {
    source = 'chat';
  }
  return { hours: windows.length === 0 ? { kind: 'triggerOnly' } : { kind: 'windows', windows }, source };
}

export type ParticipationMode = 'unrestricted' | 'none' | 'custom' | 'ask';

/** What the "no schedule restriction" option should promise about the global setting. */
export type UnrestrictedHintKind = 'default' | 'globalWindows' | 'globalGate';

/** Which description matches the effective global participation level. */
export function unrestrictedHintKind(global: ParticipationView | null): UnrestrictedHintKind {
  if ((global?.active_windows?.length ?? 0) > 0) {
    return 'globalWindows';
  }
  return scheduled(global) ? 'globalGate' : 'default';
}

/**
 * Which mode the edit dialog opens in. Explicit-only wins. Otherwise the mode
 * describes this Chat's own override: its own periods are "custom", its own
 * empty/attention-only gate with no global periods to inherit is "none", and
 * no own gate (including keywords or a false switch) is "unrestricted" even
 * when global gating applies. A Chat gating without periods still stays
 * "unrestricted" when global provides the periods it inherits.
 */
export function initialParticipationMode(
  chat: ParticipationView | null,
  global: ParticipationView | null,
): ParticipationMode {
  const { hours } = effectiveActiveHours(chat, global);
  if (hours.kind === 'askOnly' || hours.kind === 'atOnly') {
    return 'ask';
  }
  if (chat?.active_windows !== undefined) {
    return chat.active_windows.length === 0 ? 'none' : 'custom';
  }
  if (chat !== null && scheduled(chat)) {
    const globalHasWindows = (global?.active_windows?.length ?? 0) > 0;
    return globalHasWindows ? 'unrestricted' : 'none';
  }
  return 'unrestricted';
}
