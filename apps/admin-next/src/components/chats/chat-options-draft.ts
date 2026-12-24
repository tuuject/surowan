/**
 * Pure draft logic for the whole Chat options page: the editable draft, the
 * fresh draft a snapshot starts from, how a refreshed snapshot is adopted, and
 * the single `PATCH` body a save sends.
 *
 * Kept out of React so the boundary rules the old per-section dialogs carried
 * are unit-testable: only a section that actually differs from the snapshot
 * enters the body, an untouched probability keeps its stored precision, a
 * switched-off group memory still sends `enabled: false`, and an inherited
 * entry gate only sends `null` for a field the Chat really overrode.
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
  readonly key: number;
  start: string;
  end: string;
  endMidnight: boolean;
  readonly days: boolean[];
}

export interface BasicDraft {
  readonly topicIds: string;
  readonly language: ChatLanguage | '';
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

export interface ChatOptionsDraft {
  readonly basic: BasicDraft;
  readonly participation: ParticipationDraft;
  readonly proactive: ProactiveDraft;
  readonly decisionGate: DecisionGateDraft | null;
  readonly groupMemory: GroupMemoryDraft;
  readonly mcp: McpDraft;
}

/** What a fresh draft and the parse need from the two independent queries. */
export interface ChatOptionsSource {
  readonly chat: ChatEntry;
  readonly view: ChatsView;
  readonly servers: { readonly servers: readonly McpServerView[] } | undefined;
  readonly globalGate: DecisionGateValues | undefined;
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

let windowKey = 0;

export function draftsFromWindows(windows: readonly ParticipationWindow[]): WindowDraft[] {
  return windows.map((window) => ({
    key: windowKey++,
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

function decisionGateDraftOf(chat: ChatEntry, global: DecisionGateValues | undefined): DecisionGateDraft | null {
  if (global === undefined) {
    return null;
  }
  const override: ChatDecisionGateView | null = chat.saved?.decision_gate ?? null;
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

function groupMemoryDraftOf(saved: GroupMemoryView | null): GroupMemoryDraft {
  return {
    enabled: saved?.enabled === true,
    idleMinutes: String(saved?.idle_minutes ?? 30),
    thirtyHourClock: saved?.thirty_hour_clock ?? 'off',
  };
}

function basicDraftOf(chat: ChatEntry): BasicDraft {
  const saved = chat.saved ?? null;
  const inheritsModel = saved === null || saved.provider === null;
  const model = inheritsModel ? 'inherit' : modelKey(saved.provider, saved.model ?? '');
  const thinking: ThinkingLevel | 'inherit' =
    saved?.thinking_level ?? (inheritsModel ? 'inherit' : (saved.effective.thinking_level ?? 'off'));
  return {
    topicIds: saved?.topic_ids?.join(', ') ?? '',
    language: saved?.language ?? '',
    model,
    thinking,
  };
}

/** The draft a snapshot starts from; the baseline a save diffs against. */
export function freshChatOptionsDraft(source: ChatOptionsSource): ChatOptionsDraft {
  const { chat, view, servers, globalGate } = source;
  const saved = chat.saved ?? chat.active;
  const participation = saved?.participation ?? null;
  const globalParticipation = view.global_participation;
  const mode = initialParticipationMode(participation, globalParticipation);
  const windows = mode === 'custom' ? (participation?.active_windows ?? globalParticipation?.active_windows ?? []) : [];
  const effective = proactiveSettings(chat, view);
  const savedBindings = chat.saved?.mcp ?? null;
  return {
    basic: basicDraftOf(chat),
    participation: {
      mode,
      drafts: draftsFromWindows(windows),
      keywords: participation?.trigger_keywords ?? [],
      keywordInput: '',
    },
    proactive: {
      mode: initialProactiveMode(chat),
      base: percent(effective.base_probability),
      increment: percent(effective.increment),
      pity: String(effective.hard_pity),
    },
    decisionGate: decisionGateDraftOf(chat, globalGate),
    groupMemory: groupMemoryDraftOf(saved?.group_memory ?? null),
    mcp: {
      mode: savedBindings === null ? 'inherit' : savedBindings.length === 0 ? 'none' : 'explicit',
      drafts: servers === undefined ? new Map() : bindingDraftsOf(servers, chat),
    },
  };
}

function sameWindows(left: readonly ParticipationWindow[], right: readonly ParticipationWindow[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameBindingDrafts(left: ReadonlyMap<string, BindingDraft>, right: ReadonlyMap<string, BindingDraft>): boolean {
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

/** Whether two drafts are the same edit; the poll may replace a clean form's baseline. */
export function sameChatOptionsDraft(left: ChatOptionsDraft, right: ChatOptionsDraft): boolean {
  const basic =
    left.basic.topicIds === right.basic.topicIds &&
    left.basic.language === right.basic.language &&
    left.basic.model === right.basic.model &&
    left.basic.thinking === right.basic.thinking;
  const participation =
    left.participation.mode === right.participation.mode &&
    sameKeywordList(left.participation.keywords, right.participation.keywords) &&
    left.participation.keywordInput === right.participation.keywordInput &&
    sameWindows(windowsFromDrafts(left.participation.drafts), windowsFromDrafts(right.participation.drafts));
  const proactive =
    left.proactive.mode === right.proactive.mode &&
    left.proactive.base === right.proactive.base &&
    left.proactive.increment === right.proactive.increment &&
    left.proactive.pity === right.proactive.pity;
  const decisionGate =
    (left.decisionGate === null && right.decisionGate === null) ||
    (left.decisionGate !== null &&
      right.decisionGate !== null &&
      JSON.stringify(left.decisionGate) === JSON.stringify(right.decisionGate));
  const groupMemory =
    left.groupMemory.enabled === right.groupMemory.enabled &&
    left.groupMemory.idleMinutes === right.groupMemory.idleMinutes &&
    left.groupMemory.thirtyHourClock === right.groupMemory.thirtyHourClock;
  const mcp = left.mcp.mode === right.mcp.mode && sameBindingDrafts(left.mcp.drafts, right.mcp.drafts);
  return basic && participation && proactive && decisionGate && groupMemory && mcp;
}

/** The baseline a save pins: the snapshot's revision plus its fresh draft. */
export interface ChatOptionsBaseline {
  readonly revision: string;
  readonly draft: ChatOptionsDraft;
}

/**
 * Decides whether a polled snapshot replaces the page's baseline. A clean page
 * follows the new snapshot (including a revision moved by an unrelated config
 * edit elsewhere); a dirty one keeps its baseline so a save still carries the
 * revision it actually started from. A pre-save props revision that arrives
 * after our own save is ignored until a genuinely different snapshot appears.
 */
export function chatOptionsSnapshotUpdate(input: {
  readonly incoming: ChatOptionsBaseline;
  readonly baseline: ChatOptionsBaseline;
  readonly superseded: string | null;
  readonly clean: boolean;
}): { readonly adopt: boolean; readonly superseded: string | null } {
  if (input.superseded !== null && input.incoming.revision === input.superseded) {
    return { adopt: false, superseded: input.superseded };
  }
  const changed =
    input.incoming.revision !== input.baseline.revision ||
    !sameChatOptionsDraft(input.incoming.draft, input.baseline.draft);
  if (!changed) {
    return { adopt: false, superseded: null };
  }
  return { adopt: input.clean, superseded: null };
}
