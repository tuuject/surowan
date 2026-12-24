/**
 * The combined-write half of the Chat options page: turns the edited sections
 * and their pinned baseline into the single `PATCH /api/chats/:id` body, the
 * per-section changed / invalid flags and the validation messages.
 *
 * Only a section with an overlay is validated or sent; a section the user never
 * touched never blocks the save.
 */
import type { ChatSettings, ChatsView, DecisionGateChatPatch, ProactiveReplyWrite } from '../../lib/api/chats.ts';
import type { McpServerView } from '../../lib/api/mcp-servers.ts';
import type { ThinkingLevel } from '../../lib/api/models.ts';
import type { ChatHost } from '../../lib/host.ts';
import { keywordsWithPending } from '../../lib/trigger-keywords.ts';
import { DECISION_GATE_BEHAVIOR_FIELDS, parseField } from '../decision-gate/fields.ts';
import { initialParticipationMode } from './active-hours.ts';
import { type BindingDraft, type BindingMode, bindingWriteBody } from './mcp-binding-draft.ts';
import { buildParticipationPatch, type ParticipationPatch } from './participation-patch.ts';
import {
  type BasicDraft,
  type ChatOptionsEdits,
  type ChatOptionsSectionId,
  type ChatOptionsSource,
  type ChatPatch,
  type DecisionGateDraft,
  type GroupMemoryDraft,
  type ProactiveDraft,
  freshDecisionGateDraft,
  freshParticipationDraft,
  modelKey,
  onlySwitch,
  probabilityOf,
  proactiveSettings,
  validId,
  windowFromDraft,
  windowsFromDrafts,
} from './chat-options-draft.ts';

export type ChatOptionsErrorKey =
  | 'invalidTopicIds'
  | 'thinkingRequired'
  | 'thinkingUnsupported'
  | 'windowsEmpty'
  | 'invalidWindow'
  | 'proactiveInvalid'
  | 'decisionGateInvalid'
  | 'groupMemoryInvalid'
  | 'mcpNoServers'
  | 'mcpNeedsBinding'
  | 'mcpNeedsTools';

export interface ChatOptionsSectionState {
  readonly changed: boolean;
  readonly invalid: boolean;
}

export interface ChatOptionsParse {
  readonly changes: ChatPatch;
  readonly changeCount: number;
  readonly errors: Partial<Record<ChatOptionsSectionId, ChatOptionsErrorKey>>;
  readonly sections: Record<ChatOptionsSectionId, ChatOptionsSectionState>;
  readonly invalid: boolean;
}

const SECTION_IDS: readonly ChatOptionsSectionId[] = [
  'basic',
  'participation',
  'proactive',
  'decisionGate',
  'groupMemory',
  'mcp',
];

const NO_STATE: ChatOptionsSectionState = { changed: false, invalid: false };

/** The model override the basic section resolves to, or `undefined` when the catalog has none. */
function selectedModel(
  catalog: Pick<ChatsView, 'models' | 'defaults'>,
  model: string,
):
  | { readonly provider: string; readonly model: string; readonly thinking_levels: readonly ThinkingLevel[] }
  | undefined {
  const key = model === 'inherit' ? modelKey(catalog.defaults.provider ?? '', catalog.defaults.model ?? '') : model;
  return catalog.models.find((item) => modelKey(item.provider, item.model) === key);
}

/**
 * The basic section's request settings, or the reason the draft cannot be sent.
 * An inherited identity may be incomplete: that saves as a legal chat that
 * starts no invocation, so only an identity that names a level is checked.
 */
function basicSettings(
  host: ChatHost,
  draft: BasicDraft,
  view: ChatsView,
): { readonly settings?: ChatSettings; readonly error?: ChatOptionsErrorKey } {
  const topics = draft.topicIds.trim();
  const topicIds = host === 'discord' || topics.length === 0 ? null : topics.split(/[\s,]+/);
  if (
    topicIds !== null &&
    (topicIds.some((topic) => !validId(topic, true)) || new Set(topicIds).size !== topicIds.length)
  ) {
    return { error: 'invalidTopicIds' };
  }
  const inheritAllowed = draft.model === 'inherit';
  if (draft.thinking === 'inherit' && !inheritAllowed) {
    return { error: 'thinkingRequired' };
  }
  const selected = selectedModel(view, draft.model);
  const effectiveLevel = draft.thinking === 'inherit' ? view.defaults.thinking_level : draft.thinking;
  const override = draft.model === 'inherit' ? null : selected;
  const levels = selected?.thinking_levels ?? [];
  if (
    override === undefined ||
    (selected !== undefined && effectiveLevel !== null && !levels.includes(effectiveLevel))
  ) {
    return { error: 'thinkingUnsupported' };
  }
  return {
    settings: {
      ...(host === 'discord' ? {} : { topic_ids: topicIds }),
      language: draft.language === '' ? null : draft.language,
      provider: override?.provider ?? null,
      model: override?.model ?? null,
      thinking_level: draft.thinking === 'inherit' ? null : draft.thinking,
    },
  };
}

function proactivePatch(
  source: ChatOptionsSource,
  draft: ProactiveDraft,
): { readonly patch?: ProactiveReplyWrite; readonly error?: ChatOptionsErrorKey } {
  if (draft.mode !== 'custom') {
    return { patch: { mode: draft.mode } };
  }
  const effective = proactiveSettings(source.chat, source.view);
  const baseProbability = probabilityOf(draft.base, effective.base_probability);
  const step = probabilityOf(draft.increment, effective.increment);
  const hardPity = Number(draft.pity);
  if (
    draft.base.trim() === '' ||
    draft.increment.trim() === '' ||
    draft.pity.trim() === '' ||
    !Number.isFinite(baseProbability) ||
    !Number.isFinite(step) ||
    baseProbability < 0 ||
    baseProbability > 1 ||
    step < 0 ||
    step > 1 ||
    !Number.isInteger(hardPity) ||
    hardPity < 1
  ) {
    return { error: 'proactiveInvalid' };
  }
  return {
    patch: { mode: 'custom', base_probability: baseProbability, increment: step, hard_pity: hardPity },
  };
}

/**
 * The entry-gate patch. A field whose raw draft still equals the baseline's raw
 * value is not an edit even when parsing would normalise it, so an untouched
 * number or a question with surrounding whitespace is never rewritten.
 */
function decisionGatePatch(
  fresh: DecisionGateDraft,
  draft: DecisionGateDraft,
): { readonly patch?: DecisionGateChatPatch; readonly error?: boolean } {
  const patch: Record<string, unknown> = {};
  for (const spec of DECISION_GATE_BEHAVIOR_FIELDS) {
    const wasSet = fresh.overridden[spec.key] === true;
    if (draft.overridden[spec.key] !== true) {
      // `null` only removes an override this Chat actually had.
      if (wasSet) {
        patch[spec.key] = null;
      }
      continue;
    }
    const parsed = parseField(spec, draft.values[spec.key] ?? '');
    if (parsed === null || (typeof parsed === 'object' && parsed !== null)) {
      return { error: true };
    }
    if (wasSet && draft.values[spec.key] === fresh.values[spec.key]) {
      continue;
    }
    patch[spec.key] = parsed;
  }
  return Object.keys(patch).length === 0 ? {} : { patch: patch as DecisionGateChatPatch };
}

function groupMemoryBody(draft: GroupMemoryDraft): {
  readonly body?: ChatPatch['group_memory'];
  readonly error?: ChatOptionsErrorKey;
} {
  if (!draft.enabled) {
    return { body: { enabled: false } };
  }
  const minutes = Number(draft.idleMinutes);
  if (draft.idleMinutes.trim() === '' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1_440) {
    return { error: 'groupMemoryInvalid' };
  }
  return { body: { enabled: true, idle_minutes: minutes, thirty_hour_clock: draft.thirtyHourClock } };
}

function mcpValidation(
  mode: BindingMode,
  drafts: ReadonlyMap<string, BindingDraft>,
  servers: readonly McpServerView[] | undefined,
): ChatOptionsErrorKey | undefined {
  if (mode !== 'explicit' || servers === undefined) {
    return undefined;
  }
  if (servers.length === 0) {
    return 'mcpNoServers';
  }
  if (![...drafts.values()].some((draft) => draft.bound)) {
    return 'mcpNeedsBinding';
  }
  if ([...drafts.values()].some((draft) => draft.bound && !draft.allTools && draft.tools.size === 0)) {
    return 'mcpNeedsTools';
  }
  return undefined;
}

/**
 * Splits the edited sections into the PATCH body and per-section flags. The
 * `source` is the pinned baseline: the diff is against what the user started
 * editing from, not against a snapshot a background poll may have replaced.
 */
export function parseChatOptions(input: {
  readonly host: ChatHost;
  readonly source: ChatOptionsSource;
  readonly edits: ChatOptionsEdits;
}): ChatOptionsParse {
  const { host, source, edits } = input;
  const changes: {
    settings?: ChatSettings;
    participation?: ParticipationPatch;
    proactive_reply?: ProactiveReplyWrite;
    decision_gate?: DecisionGateChatPatch;
    group_memory?: NonNullable<ChatPatch['group_memory']>;
    mcp?: NonNullable<ChatPatch['mcp']>;
  } = {};
  const errors: Partial<Record<ChatOptionsSectionId, ChatOptionsErrorKey>> = {};
  const sections = {} as Record<ChatOptionsSectionId, ChatOptionsSectionState>;

  // Basic.
  if (edits.basic !== undefined) {
    const basic = basicSettings(host, edits.basic, source.view);
    if (basic.error !== undefined) {
      errors.basic = basic.error;
    } else if (basic.settings !== undefined) {
      changes.settings = basic.settings;
    }
    sections.basic = { changed: basic.error === undefined, invalid: basic.error !== undefined };
  } else {
    sections.basic = NO_STATE;
  }

  // Participation.
  if (edits.participation !== undefined) {
    const draft = edits.participation;
    const patch = buildParticipationPatch({
      host,
      initialMode: freshParticipationMode(source),
      mode: draft.mode,
      globalSwitch: onlySwitch(host, source.view.global_participation),
      initialWindows: windowsFromDrafts(freshParticipationDraft(source).drafts),
      windows: windowsFromDrafts(draft.drafts),
      initialKeywords: freshParticipationDraft(source).keywords,
      keywords: keywordsWithPending(draft.keywords, draft.keywordInput),
    });
    if (draft.mode === 'custom') {
      if (draft.drafts.length === 0) {
        errors.participation = 'windowsEmpty';
      } else if (draft.drafts.some((item) => windowFromDraft(item) === undefined)) {
        errors.participation = 'invalidWindow';
      }
    }
    if (patch !== null && errors.participation === undefined) {
      changes.participation = patch;
    }
    sections.participation = { changed: patch !== null, invalid: errors.participation !== undefined };
  } else {
    sections.participation = NO_STATE;
  }

  // Proactive replies.
  if (edits.proactive !== undefined) {
    const proactive = proactivePatch(source, edits.proactive);
    if (proactive.error !== undefined) {
      errors.proactive = proactive.error;
    } else if (proactive.patch !== undefined) {
      changes.proactive_reply = proactive.patch;
    }
    sections.proactive = { changed: proactive.error === undefined, invalid: proactive.error !== undefined };
  } else {
    sections.proactive = NO_STATE;
  }

  // Entry gate.
  if (edits.decisionGate !== undefined) {
    const fresh = freshDecisionGateDraft(source);
    const gate = fresh === null ? {} : decisionGatePatch(fresh, edits.decisionGate);
    if (gate.error === true) {
      errors.decisionGate = 'decisionGateInvalid';
    } else if (gate.patch !== undefined) {
      changes.decision_gate = gate.patch;
    }
    sections.decisionGate = { changed: gate.error !== true && gate.patch !== undefined, invalid: gate.error === true };
  } else {
    sections.decisionGate = NO_STATE;
  }

  // Group memory.
  if (edits.groupMemory !== undefined) {
    const groupMemory = groupMemoryBody(edits.groupMemory);
    if (groupMemory.error !== undefined) {
      errors.groupMemory = groupMemory.error;
    } else if (groupMemory.body !== undefined) {
      changes.group_memory = groupMemory.body;
    }
    sections.groupMemory = {
      changed: groupMemory.error === undefined,
      invalid: groupMemory.error !== undefined,
    };
  } else {
    sections.groupMemory = NO_STATE;
  }

  // MCP bindings: the draft's own map is the source of truth, so a saved binding
  // whose server is missing from a stale list is preserved verbatim.
  if (edits.mcp !== undefined) {
    const mcpError = mcpValidation(edits.mcp.mode, edits.mcp.drafts, source.servers?.servers);
    if (mcpError !== undefined) {
      errors.mcp = mcpError;
    } else {
      changes.mcp = bindingWriteBody(edits.mcp.mode, edits.mcp.drafts);
    }
    sections.mcp = { changed: mcpError === undefined, invalid: mcpError !== undefined };
  } else {
    sections.mcp = NO_STATE;
  }

  const changeCount = SECTION_IDS.filter((id) => sections[id].changed).length;
  const invalid = SECTION_IDS.some((id) => sections[id].invalid);
  return { changes, changeCount, errors, sections, invalid };
}

// Imported lazily to avoid a cycle at module load: these two read the baseline
// source's participation, which is exactly what the patch is diffed against.
function freshParticipationMode(source: ChatOptionsSource) {
  const saved = source.chat.saved ?? source.chat.active;
  return initialParticipationMode(saved?.participation ?? null, source.view.global_participation);
}
