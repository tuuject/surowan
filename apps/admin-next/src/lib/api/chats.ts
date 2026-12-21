import type { ChatLanguage } from '../chat-language.ts';
import type { ChatHost } from '../host.ts';
import { call, writeHeaders } from './core.ts';
import type { AbortRunningOption, ModelApplySummary, ThinkingLevel } from './models.ts';
import type { AgentModelReference, ProviderModelReference } from './providers.ts';

export interface ParticipationWindow {
  readonly start: string;
  readonly end: string;
  /** ISO weekdays 1 (Monday) through 7 (Sunday); omitted means every day. */
  readonly days?: readonly number[];
}

/**
 * The chat-level `participation` section; `null` when the chat configures none.
 * `ask_only` is Telegram's (the `/ask` command); a Discord channel has `at_only`
 * instead, which makes an @mention of the bot the only thing that opens a batch.
 */
export interface ParticipationView {
  readonly ask_only?: boolean;
  readonly at_only?: boolean;
  readonly active_windows?: readonly ParticipationWindow[];
  readonly trigger_keywords?: readonly string[];
  readonly attention_window_seconds?: number;
}

export interface ProactiveReplyView {
  readonly enabled?: boolean;
  readonly base_probability?: number;
  readonly increment?: number;
  readonly hard_pity?: number;
}

/** The Chat's entry gate override; only the fields this Chat actually sets. */
export interface ChatDecisionGateView {
  readonly enabled?: boolean;
  readonly mode?: 'shadow' | 'enforce';
  readonly threshold?: number;
  readonly history_messages?: number;
  readonly pending_messages?: number;
  readonly instructions?: string;
}

/** One field of a Chat gate patch: `null` returns that field to the global value. */
export type DecisionGateChatPatch = {
  readonly [K in keyof ChatDecisionGateView]?: ChatDecisionGateView[K] | null;
};

/** How a dated group-memory search reads its date; absent means `off`. */
export type ThirtyHourClock = 'off' | 'non_overlapping' | 'overlapping';

export interface GroupMemoryView {
  readonly enabled: boolean;
  readonly idle_minutes?: number;
  readonly thirty_hour_clock?: ThirtyHourClock;
}

/** One per-Chat MCP binding; `null` inherits every configured server. */
export interface McpChatBindingView {
  readonly server: string;
  readonly tools?: '*' | readonly string[];
  readonly tool_policies?: readonly {
    readonly name: string;
    readonly read_only: boolean;
    readonly timeout_seconds: number;
  }[];
}

export interface ProactiveReplySettingsView {
  readonly enabled: boolean;
  readonly base_probability: number;
  readonly increment: number;
  readonly hard_pity: number;
}

/**
 * What a view without proactive replies reads as. Only a Discord view lacks them and its page never
 * opens the proactive dialog; this keeps the Telegram-only editor total instead of asserting.
 */
export const NO_PROACTIVE_REPLY: ProactiveReplySettingsView = {
  enabled: false,
  base_probability: 0,
  increment: 0,
  hard_pity: 1,
};

export type ProactiveReplyWrite =
  | { readonly mode: 'inherit' }
  | { readonly mode: 'off' }
  | {
      readonly mode: 'custom';
      readonly base_probability: number;
      readonly increment: number;
      readonly hard_pity: number;
    };

/** What a Chat create or update writes. A Discord channel has no Topics, so it sends no `topic_ids`. */
export interface ChatSettings {
  readonly topic_ids?: readonly string[] | null;
  /** `null` removes the override and returns the Chat to the default language. */
  readonly language?: ChatLanguage | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly thinking_level: ThinkingLevel | null;
}

/**
 * One side (saved or running) of a Chat's settings. The Topic list, proactive
 * replies and the entry gate belong to Telegram: a Discord channel's view has no
 * such keys at all, so a reader never takes one for a Telegram setting.
 */
export interface ChatSettingsView {
  readonly topic_ids?: readonly string[] | null;
  readonly language: ChatLanguage | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly thinking_level: ThinkingLevel | null;
  readonly participation: ParticipationView | null;
  readonly group_memory: GroupMemoryView | null;
  readonly proactive_reply?: ProactiveReplyView | null;
  readonly effective_proactive_reply?: ProactiveReplySettingsView;
  readonly decision_gate?: ChatDecisionGateView | null;
  readonly timezone: string | null;
  readonly mcp: readonly McpChatBindingView[] | null;
  readonly effective: AgentModelReference;
}

export interface ChatEntry {
  readonly host_kind: ChatHost;
  /** The chat id as its host spells it; a Discord Snowflake is only ever a string. */
  readonly id: string;
  readonly runtime_chat_id: string;
  readonly title: string | null;
  readonly type: string | null;
  readonly saved: ChatSettingsView | null;
  readonly active: ChatSettingsView | null;
}

export interface ChatsView {
  readonly host_kind: ChatHost;
  readonly revision: string;
  readonly supervised: boolean;
  readonly restart_required: readonly string[];
  /** Global default timezone; per-chat overrides ride on each item. */
  readonly timezone: string;
  readonly global_participation: ParticipationView | null;
  /** Telegram only: a Discord view has no proactive replies. */
  readonly global_proactive_reply?: ProactiveReplyView | null;
  readonly effective_global_proactive_reply?: ProactiveReplySettingsView;
  readonly defaults: AgentModelReference;
  readonly models: readonly (ProviderModelReference & {
    readonly name: string;
    readonly thinking_levels: readonly ThinkingLevel[];
  })[];
  readonly items: readonly ChatEntry[];
}

export interface ChatWriteResponse extends ChatsView {
  readonly apply: ModelApplySummary;
  /** Invocations an update stopped because they still ran on the replaced model. */
  readonly aborted_invocations?: number;
}

/**
 * Every call names its host: the id in the path is that host's own (a Telegram
 * integer or a Discord Snowflake string), and `?host=` picks the config section it is written to.
 */
function hostQuery(host: ChatHost): string {
  return `?host=${host}`;
}

export function getChats(host: ChatHost): Promise<ChatsView> {
  return call<ChatsView>(`/chats${hostQuery(host)}`);
}

export function createChat(
  host: ChatHost,
  body: ChatSettings & { readonly id: string },
  revision: string,
): Promise<ChatWriteResponse> {
  return call<ChatWriteResponse>(`/chats${hostQuery(host)}`, {
    method: 'POST',
    headers: writeHeaders(revision),
    body: JSON.stringify(body),
  });
}

export function updateChat(
  host: ChatHost,
  id: string,
  body: ChatSettings & AbortRunningOption,
  revision: string,
): Promise<ChatWriteResponse> {
  return call<ChatWriteResponse>(`/chats/${encodeURIComponent(id)}${hostQuery(host)}`, {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify(body),
  });
}

/**
 * `active_windows: null` removes the chat's windows; an empty array keeps the gate with no schedule.
 * `trigger_keywords: null` or `[]` removes the chat's own keywords. Telegram takes `ask_only`,
 * Discord takes `at_only`; each host rejects the other's switch.
 */
export function updateChatParticipation(
  host: ChatHost,
  id: string,
  body: {
    readonly active_windows?: readonly ParticipationWindow[] | null;
    readonly trigger_keywords?: readonly string[] | null;
    readonly ask_only?: boolean | null;
    readonly at_only?: boolean | null;
  },
  revision: string,
): Promise<ChatWriteResponse> {
  return call<ChatWriteResponse>(`/chats/${encodeURIComponent(id)}/participation${hostQuery(host)}`, {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify(body),
  });
}

/**
 * Omit `idle_minutes` or `thirty_hour_clock` to keep the stored value;
 * `idle_minutes: null` and `thirty_hour_clock: 'off'` remove it.
 */
export function updateChatGroupMemory(
  host: ChatHost,
  id: string,
  body: {
    readonly enabled: boolean;
    readonly idle_minutes?: number | null;
    readonly thirty_hour_clock?: ThirtyHourClock;
  },
  revision: string,
): Promise<ChatWriteResponse> {
  return call<ChatWriteResponse>(`/chats/${encodeURIComponent(id)}/group-memory${hostQuery(host)}`, {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify(body),
  });
}

export function updateChatProactiveReply(
  id: string,
  body: ProactiveReplyWrite,
  revision: string,
): Promise<ChatWriteResponse> {
  return call<ChatWriteResponse>(`/chats/${encodeURIComponent(id)}/proactive-reply`, {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify(body),
  });
}

/**
 * Per-field patch of the Chat's gate override: an omitted field is kept, and
 * `null` removes it (all six removed deletes the whole override).
 */
export function updateChatDecisionGate(
  id: string,
  body: DecisionGateChatPatch,
  revision: string,
): Promise<ChatWriteResponse> {
  return call<ChatWriteResponse>(`/chats/${encodeURIComponent(id)}/decision-gate`, {
    method: 'PUT',
    headers: writeHeaders(revision),
    body: JSON.stringify(body),
  });
}

export function deleteChat(host: ChatHost, id: string, revision: string): Promise<ChatWriteResponse> {
  return call<ChatWriteResponse>(`/chats/${encodeURIComponent(id)}${hostQuery(host)}`, {
    method: 'DELETE',
    headers: writeHeaders(revision),
  });
}
