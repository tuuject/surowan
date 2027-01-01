/**
 * Pure draft logic for the whole Chat options page: the per-section fresh
 * drafts, the overlay map a save diffs, and the single `PATCH` body it sends.
 *
 * Each section's edit is an overlay: `undefined` means the user never touched
 * it, so its value is derived on every render. With no edits at all that value
 * follows the live snapshot; the first edit pins a baseline (revision, view and
 * chat), and the whole page then shows that snapshot until the draft is saved or
 * discarded, so what is on screen is what a save diffs against. Only an edited
 * section is validated, enters the body or can block a save.
 *
 * Kept out of React so the boundary rules are unit-testable: an untouched
 * probability keeps its stored precision, a switched-off group memory still
 * sends `enabled: false`, an inherited entry gate only sends `null` for a
 * field the Chat really overrode, and a saved MCP
 * binding whose server is missing from a stale list is preserved verbatim.
 */
import {
  type ChatDecisionGateView,
  type ChatEntry,
  type ChatPatchBody,
  type ChatsView,
  type GroupMemoryView,
  NO_PROACTIVE_REPLY,
  type ParticipationView,
  type ParticipationWindow,
  type ProactiveReplySettingsView,
  type ThirtyHourClock,
} from '../../lib/api/chats.ts';
import type { DecisionGateValues } from '../../lib/api/decision-gate.ts';
import type { McpServerView } from '../../lib/api/mcp-servers.ts';
import type { ThinkingLevel } from '../../lib/api/models.ts';
import type { ChatLanguage } from '../../lib/chat-language.ts';
import type { ChatHost } from '../../lib/host.ts';
import { sameKeywordList } from '../../lib/trigger-keywords.ts';
import { DECISION_GATE_BEHAVIOR_FIELDS, type DraftValue } from '../decision-gate/fields.ts';
import { initialParticipationMode, type ParticipationMode } from './active-hours.ts';
import { type BindingDraft, type BindingMode, bindingDraftsOf } from './mcp-binding-draft.ts';

export type ChatOptionsSectionId = 'basic' | 'participation' | 'proactive' | 'decisionGate' | 'groupMemory' | 'mcp';

/** The PATCH body the page sends; only sections that changed are present. */
export type ChatPatch = ChatPatchBody;

export interface WindowDraft {
  /** `saved-<index>` for a stored window, `new-<n>` for one added in this session. */
  readonly key: string;
  start: string;
  end: string;
  endMidnight: boolean;
  readonly days: boolean[];
}

export interface BasicDraft {
  readonly topicIds: string;
  readonly language: ChatLanguage | '';
  readonly pauseByMembers: boolean;
  readonly model: string;
  readonly thinking: ThinkingLevel | 'inherit';
}

export interface ParticipationDraft {
  readonly mode: ParticipationMode;
  readonly drafts: readonly WindowDraft[];
  readonly keywords: readonly string[];
  readonly keywordInput: string;
}

export interface ProactiveDraft {
  readonly mode: 'inherit' | 'off' | 'custom';
  readonly base: string;
  readonly increment: string;
  readonly pity: string;
}

export interface DecisionGateDraft {
  readonly overridden: Readonly<Record<string, boolean>>;
  readonly values: Readonly<Record<string, DraftValue>>;
}

export interface GroupMemoryDraft {
  readonly enabled: boolean;
  readonly idleMinutes: string;
  readonly thirtyHourClock: ThirtyHourClock;
}

export interface McpDraft {
  readonly mode: BindingMode;
  readonly drafts: ReadonlyMap<string, BindingDraft>;
}

/** One section's edit: `undefined` means the user never touched it. */
export interface ChatOptionsEdits {
  readonly basic: BasicDraft | undefined;
  readonly participation: ParticipationDraft | undefined;
  readonly proactive: ProactiveDraft | undefined;
  readonly decisionGate: DecisionGateDraft | undefined;
  readonly groupMemory: GroupMemoryDraft | undefined;
  readonly mcp: McpDraft | undefined;
}

/** The snapshot plus the two independent queries a section's fresh draft reads. */
export interface ChatOptionsSource {
  readonly chat: ChatEntry;
  readonly view: ChatsView;
  readonly servers: { readonly servers: readonly McpServerView[] } | undefined;
  readonly globalGate: DecisionGateValues | undefined;
}

/**
 * The pinned baseline a save diffs against; `undefined` while nothing is edited.
 * `view` / `chat` are pinned at the first edit of any section, while `gate` and
 * `servers` are pinned when their own section is first edited, so a query that
 * resolves later is still used instead of silently dropping that section.
 */
export interface ChatOptionsBaseline {
  readonly revision: string;
  readonly view: ChatsView;
  readonly chat: ChatEntry;
  readonly gate: DecisionGateValues | undefined;
  readonly servers: { readonly servers: readonly McpServerView[] } | undefined;
}

/** The source a baseline's sections are parsed against. */
export function baselineSource(baseline: ChatOptionsBaseline): ChatOptionsSource {
  return { chat: baseline.chat, view: baseline.view, servers: baseline.servers, globalGate: baseline.gate };
}

/**
 * The one source the page displays, validates and diffs against. With no edits
 * it follows the live snapshot; once a baseline is pinned, the Chats view and
 * chat come from it, while the gate and the server list come from the baseline
 * only for the section that already has an overlay (so a query that resolves
 * later is still used for the section's first edit).
 */
export function chatOptionsSource(
  baseline: ChatOptionsBaseline | undefined,
  live: ChatOptionsSource,
  edits: ChatOptionsEdits,
): ChatOptionsSource {
  if (baseline === undefined) {
    return live;
  }
  return {
    chat: baseline.chat,
    view: baseline.view,
    servers: edits.mcp === undefined ? live.servers : baseline.servers,
    globalGate: edits.decisionGate === undefined ? live.globalGate : baseline.gate,
  };
}

export function emptyEdits(): ChatOptionsEdits {
  return {
    basic: undefined,
    participation: undefined,
    proactive: undefined,
    decisionGate: undefined,
    groupMemory: undefined,
    mcp: undefined,
  };
}

export function hasEdits(edits: ChatOptionsEdits): boolean {
  return (
    edits.basic !== undefined ||
    edits.participation !== undefined ||
    edits.proactive !== undefined ||
    edits.decisionGate !== undefined ||
    edits.groupMemory !== undefined ||
    edits.mcp !== undefined
  );
}

export function modelKey(provider: string, model: string): string {
  return JSON.stringify([provider, model]);
}

export function validId(value: string, positive = false): boolean {
  return (
    (positive ? /^[1-9][0-9]{0,15}$/ : /^-?[1-9][0-9]{0,15}$/).test(value) &&
    BigInt(value) <= 9007199254740991n &&
    BigInt(value) >= -9007199254740991n
  );
}

/**
 * The one window-key source, so a fresh draft and an added row never collide.
 * Only event handlers call it: a render must never allocate a key, or an
 * unrelated re-render would remount every time input and drop its focus.
 */
let windowKey = 0;

export function nextWindowKey(): string {
  windowKey += 1;
  return `new-${windowKey}`;
}

/** Stored windows get a deterministic key, so a re-render keeps the same rows. */
export function draftsFromWindows(windows: readonly ParticipationWindow[]): WindowDraft[] {
  return windows.map((window, index) => ({
    key: `saved-${index}`,
    start: window.start,
    end: window.end === '24:00' ? '' : window.end,
    endMidnight: window.end === '24:00',
    days: [1, 2, 3, 4, 5, 6, 7].map((day) => window.days === undefined || window.days.includes(day)),
  }));
}

export function windowFromDraft(draft: WindowDraft): ParticipationWindow | undefined {
  const end = draft.endMidnight ? '24:00' : draft.end;
  if (draft.start === '' || end === '' || draft.start === end) {
    return undefined;
  }
  const days = draft.days.flatMap((on, index) => (on ? [index + 1] : []));
  // The configuration schema requires at least one weekday; an all-off row is
  // not a window the server would accept.
  if (days.length === 0) {
    return undefined;
  }
  return days.length === 7 ? { start: draft.start, end } : { start: draft.start, end, days };
}

export function windowsFromDrafts(drafts: readonly WindowDraft[]): ParticipationWindow[] {
  return drafts.map(windowFromDraft).filter((window): window is ParticipationWindow => window !== undefined);
}

/** Telegram's switch is `ask_only`; a Discord channel's is `at_only`. */
export function onlySwitch(host: ChatHost, participation: ParticipationView | null | undefined): boolean | undefined {
  return host === 'discord' ? participation?.at_only : participation?.ask_only;
}

function percent(value: number): string {
  return String(Number((value * 100).toFixed(2)));
}

/** An untouched field keeps the stored probability exactly; `percent` only rounds for display. */
export function probabilityOf(text: string, original: number): number {
  return text === percent(original) ? original : Number(text) / 100;
}

function initialProactiveMode(chat: ChatEntry): ProactiveDraft['mode'] {
  const override = chat.saved?.proactive_reply ?? null;
  if (override === null) {
    return 'inherit';
  }
  return override.enabled === false ? 'off' : 'custom';
}

export function proactiveSettings(chat: ChatEntry, view: ChatsView): ProactiveReplySettingsView {
  return chat.saved?.effective_proactive_reply ?? view.effective_global_proactive_reply ?? NO_PROACTIVE_REPLY;
}

export function freshBasicDraft(chat: ChatEntry): BasicDraft {
  const saved = chat.saved ?? null;
  const inheritsModel = saved === null || saved.provider === null;
  const model = inheritsModel ? 'inherit' : modelKey(saved.provider, saved.model ?? '');
  const thinking: ThinkingLevel | 'inherit' =
    saved?.thinking_level ?? (inheritsModel ? 'inherit' : (saved.effective.thinking_level ?? 'off'));
  return {
    topicIds: saved?.topic_ids?.join(', ') ?? '',
    language: saved?.language ?? '',
    pauseByMembers: saved?.pause_by_members ?? false,
    model,
    thinking,
  };
}

/**
 * The participation draft. The Chat's own windows are kept even in a mode that
 * does not show them (ask-only), so switching to "custom" restores them instead
 * of silently dropping the schedule.
 */
export function freshParticipationDraft(source: ChatOptionsSource): ParticipationDraft {
  const { chat, view } = source;
  const saved = chat.saved ?? chat.active;
  const participation = saved?.participation ?? null;
  const globalParticipation = view.global_participation;
  const windows = participation?.active_windows ?? globalParticipation?.active_windows ?? [];
  return {
    mode: initialParticipationMode(participation, globalParticipation),
    drafts: draftsFromWindows(windows),
    keywords: participation?.trigger_keywords ?? [],
    keywordInput: '',
  };
}

export function freshProactiveDraft(source: ChatOptionsSource): ProactiveDraft {
  const effective = proactiveSettings(source.chat, source.view);
  return {
    mode: initialProactiveMode(source.chat),
    base: percent(effective.base_probability),
    increment: percent(effective.increment),
    pity: String(effective.hard_pity),
  };
}

/** `null` while the global gate query has no data: the section cannot be edited. */
export function freshDecisionGateDraft(source: ChatOptionsSource): DecisionGateDraft | null {
  const global = source.globalGate;
  if (global === undefined) {
    return null;
  }
  const override: ChatDecisionGateView | null = source.chat.saved?.decision_gate ?? null;
  const overridden: Record<string, boolean> = {};
  const values: Record<string, DraftValue> = {};
  for (const spec of DECISION_GATE_BEHAVIOR_FIELDS) {
    const has = override !== null && Object.hasOwn(override, spec.key);
    overridden[spec.key] = has;
    const value = has ? (override as Readonly<Record<string, unknown>>)[spec.key] : global[spec.key];
    values[spec.key] = typeof value === 'boolean' ? value : String(value);
  }
  return { overridden, values };
}

export function freshGroupMemoryDraft(saved: GroupMemoryView | null): GroupMemoryDraft {
  return {
    enabled: saved?.enabled === true,
    idleMinutes: String(saved?.idle_minutes ?? 30),
    thirtyHourClock: saved?.thirty_hour_clock ?? 'off',
  };
}

/** `null` while the server list query has no data: the section cannot be edited. */
export function freshMcpDraft(source: ChatOptionsSource): McpDraft | null {
  const servers = source.servers;
  if (servers === undefined) {
    return null;
  }
  const savedBindings = source.chat.saved?.mcp ?? null;
  const drafts = new Map(bindingDraftsOf(servers, source.chat));
  // A saved binding whose alias is missing from a stale server list stays in the
  // draft, so the request body preserves it instead of silently dropping it.
  for (const binding of savedBindings ?? []) {
    if (drafts.has(binding.server)) {
      continue;
    }
    drafts.set(binding.server, {
      server: binding.server,
      bound: true,
      allTools: binding.tools === undefined || binding.tools === '*',
      tools: new Set(binding.tools === undefined || binding.tools === '*' ? [] : binding.tools),
      policies: (binding.tool_policies ?? []).map((policy) => ({
        name: policy.name,
        readOnly: policy.read_only,
        timeout: String(policy.timeout_seconds),
      })),
    });
  }
  return {
    mode: savedBindings === null ? 'inherit' : savedBindings.length === 0 ? 'none' : 'explicit',
    drafts,
  };
}

export function sameBasicDraft(left: BasicDraft, right: BasicDraft): boolean {
  return (
    left.topicIds === right.topicIds &&
    left.language === right.language &&
    left.pauseByMembers === right.pauseByMembers &&
    left.model === right.model &&
    left.thinking === right.thinking
  );
}

/**
 * Whether two participation drafts are the same. The rows are compared field by
 * field, not through `windowsFromDrafts`: a half-typed or all-weekdays-off row
 * is filtered out of the parsed windows, and comparing the parsed result would
 * call that row unchanged and drop the whole overlay.
 */
export function sameParticipationDraft(left: ParticipationDraft, right: ParticipationDraft): boolean {
  if (
    left.mode !== right.mode ||
    !sameKeywordList(left.keywords, right.keywords) ||
    left.keywordInput !== right.keywordInput ||
    left.drafts.length !== right.drafts.length
  ) {
    return false;
  }
  return left.drafts.every((row, index) => {
    const other = right.drafts[index];
    return (
      other !== undefined &&
      row.start === other.start &&
      row.end === other.end &&
      row.endMidnight === other.endMidnight &&
      row.days.length === other.days.length &&
      row.days.every((on, day) => on === other.days[day])
    );
  });
}

export function sameProactiveDraft(left: ProactiveDraft, right: ProactiveDraft): boolean {
  return (
    left.mode === right.mode &&
    left.base === right.base &&
    left.increment === right.increment &&
    left.pity === right.pity
  );
}

export function sameDecisionGateDraft(left: DecisionGateDraft, right: DecisionGateDraft): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function sameGroupMemoryDraft(left: GroupMemoryDraft, right: GroupMemoryDraft): boolean {
  return (
    left.enabled === right.enabled &&
    left.idleMinutes === right.idleMinutes &&
    left.thirtyHourClock === right.thirtyHourClock
  );
}

export function sameBindingDrafts(
  left: ReadonlyMap<string, BindingDraft>,
  right: ReadonlyMap<string, BindingDraft>,
): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [key, value] of left) {
    const other = right.get(key);
    if (
      other === undefined ||
      value.bound !== other.bound ||
      value.allTools !== other.allTools ||
      value.tools.size !== other.tools.size ||
      [...value.tools].some((tool) => !other.tools.has(tool)) ||
      JSON.stringify(value.policies) !== JSON.stringify(other.policies)
    ) {
      return false;
    }
  }
  return true;
}

export function sameMcpDraft(left: McpDraft, right: McpDraft): boolean {
  return left.mode === right.mode && sameBindingDrafts(left.drafts, right.drafts);
}

/** The section's value derived from a snapshot; `null` when its query has no data. */
export function freshSectionDraft(
  section: ChatOptionsSectionId,
  source: ChatOptionsSource,
): BasicDraft | ParticipationDraft | ProactiveDraft | DecisionGateDraft | GroupMemoryDraft | McpDraft | null {
  switch (section) {
    case 'basic':
      return freshBasicDraft(source.chat);
    case 'participation':
      return freshParticipationDraft(source);
    case 'proactive':
      return freshProactiveDraft(source);
    case 'decisionGate':
      return freshDecisionGateDraft(source);
    case 'groupMemory':
      return freshGroupMemoryDraft(source.chat.saved?.group_memory ?? null);
    case 'mcp':
      return freshMcpDraft(source);
    default: {
      const unreachable: never = section;
      return unreachable;
    }
  }
}

/** Whether an edit is identical to the section's fresh draft; then it is not an edit. */
export function isSectionUnchanged(section: ChatOptionsSectionId, draft: unknown, fresh: unknown): boolean {
  switch (section) {
    case 'basic':
      return sameBasicDraft(draft as BasicDraft, fresh as BasicDraft);
    case 'participation':
      return sameParticipationDraft(draft as ParticipationDraft, fresh as ParticipationDraft);
    case 'proactive':
      return sameProactiveDraft(draft as ProactiveDraft, fresh as ProactiveDraft);
    case 'decisionGate':
      return sameDecisionGateDraft(draft as DecisionGateDraft, fresh as DecisionGateDraft);
    case 'groupMemory':
      return sameGroupMemoryDraft(draft as GroupMemoryDraft, fresh as GroupMemoryDraft);
    case 'mcp':
      return sameMcpDraft(draft as McpDraft, fresh as McpDraft);
    default: {
      const unreachable: never = section;
      return unreachable;
    }
  }
}
