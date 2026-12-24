/**
 * The combined-write half of the Chat options page: turns a draft and its
 * fresh baseline into the single `PATCH /api/chats/:id` body, the per-section
 * changed / invalid flags and the validation messages.
 */
import type {
  ChatEntry,
  ChatSettings,
  ChatsView,
  DecisionGateChatPatch,
  ProactiveReplyWrite,
} from '../../lib/api/chats.ts';
import type { McpServerView } from '../../lib/api/mcp-servers.ts';
import type { ThinkingLevel } from '../../lib/api/models.ts';
import type { ChatHost } from '../../lib/host.ts';
import { keywordsWithPending } from '../../lib/trigger-keywords.ts';
import { DECISION_GATE_BEHAVIOR_FIELDS, parseField } from '../decision-gate/fields.ts';
import {
  type BasicDraft,
  type ChatOptionsDraft,
  type ChatOptionsSectionId,
  type ChatPatch,
  type DecisionGateDraft,
  type GroupMemoryDraft,
  modelKey,
  onlySwitch,
  type ProactiveDraft,
  proactiveSettings,
  probabilityOf,
  sameChatOptionsDraft,
  validId,
  windowFromDraft,
  windowsFromDrafts,
} from './chat-options-draft.ts';
import { type BindingDraft, type BindingMode, bindingWriteBody, reconcileBindingDrafts } from './mcp-binding-draft.ts';
import { buildParticipationPatch, type ParticipationPatch } from './participation-patch.ts';

export interface ChatOptionsSectionState {
  readonly changed: boolean;
  readonly invalid: boolean;
}

export interface ChatOptionsParse {
  readonly changes: ChatPatch;
  readonly changeCount: number;
  readonly errors: Partial<Record<ChatOptionsSectionId, string>>;
  readonly sections: Record<ChatOptionsSectionId, ChatOptionsSectionState>;
  readonly invalid: boolean;
  readonly discardable: boolean;
  readonly adoptable: boolean;
}

const SECTION_IDS: readonly ChatOptionsSectionId[] = [
  'basic',
  'participation',
  'proactive',
  'decisionGate',
  'groupMemory',
  'mcp',
];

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
): { readonly settings?: ChatSettings; readonly error?: string } {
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
  chat: ChatEntry,
  view: ChatsView,
  draft: ProactiveDraft,
): { readonly patch?: ProactiveReplyWrite; readonly error?: string } {
  if (draft.mode !== 'custom') {
    return { patch: { mode: draft.mode } };
  }
  const effective = proactiveSettings(chat, view);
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
    if (wasSet && fresh.values[spec.key] === parsed) {
      continue;
    }
    patch[spec.key] = parsed;
  }
  return Object.keys(patch).length === 0 ? {} : { patch: patch as DecisionGateChatPatch };
}

function groupMemoryBody(draft: GroupMemoryDraft): {
  readonly body?: ChatPatch['group_memory'];
  readonly error?: string;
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
): string | undefined {
  if (mode !== 'explicit') {
    return undefined;
  }
  if (servers === undefined) {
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
 * Splits the whole page's draft into the PATCH body and per-section flags. A
 * section that is unavailable (the MCP server list or the global gate query
 * failed) contributes nothing and blocks nothing: the rest of the page still
 * saves.
 */
export function parseChatOptionsDraft(input: {
  readonly host: ChatHost;
  readonly view: ChatsView;
  readonly chat: ChatEntry;
  readonly fresh: ChatOptionsDraft;
  readonly draft: ChatOptionsDraft;
  readonly servers: readonly McpServerView[] | undefined;
}): ChatOptionsParse {
  const { host, view, chat, fresh, draft, servers } = input;
  const changes: {
    settings?: ChatSettings;
    participation?: ParticipationPatch;
    proactive_reply?: ProactiveReplyWrite;
    decision_gate?: DecisionGateChatPatch;
    group_memory?: NonNullable<ChatPatch['group_memory']>;
    mcp?: NonNullable<ChatPatch['mcp']>;
  } = {};
  const errors: Partial<Record<ChatOptionsSectionId, string>> = {};
  const sections = {} as Record<ChatOptionsSectionId, ChatOptionsSectionState>;

  // Basic: compare the resolved settings, so an untouched identity is not sent.
  const basic = basicSettings(host, draft.basic, view);
  if (basic.error !== undefined) {
    errors.basic = basic.error;
  }
  const freshBasic = basicSettings(host, fresh.basic, view);
  const basicChanged =
    basic.settings !== undefined && JSON.stringify(basic.settings) !== JSON.stringify(freshBasic.settings);
  if (basic.settings !== undefined && basicChanged) {
    changes.settings = basic.settings;
  }
  sections.basic = { changed: basicChanged, invalid: basic.error !== undefined };

  // Participation.
  const globalSwitch = onlySwitch(host, view.global_participation);
  const participationPatch = buildParticipationPatch({
    host,
    initialMode: fresh.participation.mode,
    mode: draft.participation.mode,
    globalSwitch,
    initialWindows: windowsFromDrafts(fresh.participation.drafts),
    windows: windowsFromDrafts(draft.participation.drafts),
    initialKeywords: fresh.participation.keywords,
    keywords: keywordsWithPending(draft.participation.keywords, draft.participation.keywordInput),
  });
  if (draft.participation.mode === 'custom') {
    if (draft.participation.drafts.length === 0) {
      errors.participation = 'windowsEmpty';
    } else if (draft.participation.drafts.some((item) => windowFromDraft(item) === undefined)) {
      errors.participation = 'invalidWindow';
    }
  }
  const participationChanged = participationPatch !== null;
  if (participationPatch !== null) {
    changes.participation = participationPatch;
  }
  sections.participation = { changed: participationChanged, invalid: errors.participation !== undefined };

  // Proactive replies.
  const proactive = proactivePatch(chat, view, draft.proactive);
  if (proactive.error !== undefined) {
    errors.proactive = proactive.error;
  }
  const freshProactive = proactivePatch(chat, view, fresh.proactive);
  const proactiveChanged =
    proactive.patch !== undefined && JSON.stringify(proactive.patch) !== JSON.stringify(freshProactive.patch);
  if (proactive.patch !== undefined && proactiveChanged) {
    changes.proactive_reply = proactive.patch;
  }
  sections.proactive = { changed: proactiveChanged, invalid: proactive.error !== undefined };

  // Entry gate.
  const gateFresh = fresh.decisionGate;
  const gateDraft = draft.decisionGate;
  if (gateFresh === null || gateDraft === null) {
    sections.decisionGate = { changed: false, invalid: false };
  } else {
    const gate = decisionGatePatch(gateFresh, gateDraft);
    if (gate.error === true) {
      errors.decisionGate = 'decisionGateInvalid';
    }
    if (gate.patch !== undefined) {
      changes.decision_gate = gate.patch;
    }
    sections.decisionGate = { changed: gate.patch !== undefined, invalid: gate.error === true };
  }

  // Group memory.
  const groupMemory = groupMemoryBody(draft.groupMemory);
  if (groupMemory.error !== undefined) {
    errors.groupMemory = groupMemory.error;
  }
  const freshGroupMemory = groupMemoryBody(fresh.groupMemory);
  const groupMemoryChanged =
    groupMemory.body !== undefined && JSON.stringify(groupMemory.body) !== JSON.stringify(freshGroupMemory.body);
  if (groupMemory.body !== undefined && groupMemoryChanged) {
    changes.group_memory = groupMemory.body;
  }
  sections.groupMemory = { changed: groupMemoryChanged, invalid: groupMemory.error !== undefined };

  // MCP bindings.
  const effectiveMcp = reconcileBindingDrafts(draft.mcp.drafts, servers ?? []);
  const mcpError = mcpValidation(draft.mcp.mode, effectiveMcp, servers);
  if (mcpError !== undefined) {
    errors.mcp = mcpError;
  }
  const mcpBody = bindingWriteBody(draft.mcp.mode, effectiveMcp);
  const freshMcpBody = bindingWriteBody(fresh.mcp.mode, fresh.mcp.drafts);
  const mcpChanged = JSON.stringify(mcpBody) !== JSON.stringify(freshMcpBody);
  if (mcpChanged) {
    changes.mcp = mcpBody;
  }
  sections.mcp = { changed: mcpChanged, invalid: mcpError !== undefined };

  const changeCount = SECTION_IDS.filter((id) => sections[id].changed).length;
  const invalid = SECTION_IDS.some((id) => sections[id].invalid);
  const rawDirty = !sameChatOptionsDraft(fresh, draft);
  return {
    changes,
    changeCount,
    errors,
    sections,
    invalid,
    discardable: rawDirty || invalid,
    adoptable: !rawDirty && !invalid,
  };
}
