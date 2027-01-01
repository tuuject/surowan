/**
 * Shared fixtures for the Chat options pure-logic tests: a Chat, a Chats view,
 * a source and the baseline pinned from it.
 */
import type { ChatEntry, ChatsView } from '@/lib/api/chats.ts';
import type { DecisionGateValues } from '@/lib/api/decision-gate.ts';
import type { McpServerView } from '@/lib/api/mcp-servers.ts';
import type { ChatOptionsBaseline, ChatOptionsSource } from './chat-options-draft.ts';

export const DEFAULTS = { provider: 'agent', model: 'agent-model', thinking_level: 'low' as const };

export const GLOBAL_GATE: DecisionGateValues = {
  enabled: false,
  mode: 'shadow',
  threshold: 0.5,
  history_messages: 10,
  pending_messages: 3,
  instructions: 'Ask.',
  model: 'agent-model',
  base_url: 'https://example.test',
  timeout_ms: 3000,
};

export function server(alias: string): McpServerView {
  return {
    alias,
    transport: 'stdio',
    exposure: 'direct',
    description: null,
    skills_enabled: false,
    skills: [],
    skills_error: null,
    state: null,
    connection: { kind: 'stdio', program: 'mcp-server', argument_count: 0, env: [] },
    tools: '*',
    payload_max_bytes: 1024,
    result_max_bytes: 1024,
    tool_policies: null,
    default_tool_policy: null,
    advertised_tools: [{ name: 'tool', description: null, input_schema: null, exposed: true, policy: null }],
    bound_chats: [],
  };
}

export function chat(overrides: Partial<ChatEntry> = {}): ChatEntry {
  const saved = {
    topic_ids: ['12'],
    language: null,
    pause_by_members: false,
    provider: null,
    model: null,
    thinking_level: null,
    participation: null,
    group_memory: null,
    proactive_reply: null,
    decision_gate: null,
    timezone: null,
    mcp: null,
    effective: DEFAULTS,
  };
  return {
    host_kind: 'telegram',
    id: '-100100',
    runtime_chat_id: '-100100',
    title: 'Group',
    type: 'supergroup',
    saved,
    active: saved,
    ...overrides,
  } as ChatEntry;
}

export function view(entry: ChatEntry): ChatsView {
  return {
    host_kind: 'telegram',
    revision: 'r1',
    supervised: false,
    restart_required: [],
    timezone: 'UTC',
    global_participation: null,
    global_proactive_reply: null,
    effective_global_proactive_reply: { enabled: false, base_probability: 0, increment: 0, hard_pity: 1 },
    defaults: DEFAULTS,
    models: [{ provider: 'agent', model: 'agent-model', name: 'Agent', thinking_levels: ['off', 'low', 'high'] }],
    items: [entry],
  };
}

export function source(
  entry = chat(),
  servers?: McpServerView[],
  globalGate: DecisionGateValues | undefined = GLOBAL_GATE,
): ChatOptionsSource {
  return { chat: entry, view: view(entry), servers: servers === undefined ? undefined : { servers }, globalGate };
}

export function baselineOf(src: ChatOptionsSource, overrides: Partial<ChatOptionsBaseline> = {}): ChatOptionsBaseline {
  return {
    revision: src.view.revision,
    view: src.view,
    chat: src.chat,
    gate: src.globalGate,
    servers: src.servers,
    ...overrides,
  };
}
