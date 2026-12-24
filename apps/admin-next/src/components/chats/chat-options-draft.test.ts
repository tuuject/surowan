import { describe, expect, test } from 'vitest';
import type { ChatEntry, ChatsView } from '@/lib/api/chats.ts';
import type { DecisionGateValues } from '@/lib/api/decision-gate.ts';
import type { McpServerView } from '@/lib/api/mcp-servers.ts';
import {
  type ChatOptionsDraft,
  type ChatOptionsSource,
  freshChatOptionsDraft,
  probabilityOf,
} from './chat-options-draft.ts';
import { parseChatOptionsDraft } from './chat-options-parse.ts';

const DEFAULTS = { provider: 'agent', model: 'agent-model', thinking_level: 'low' as const };

const GLOBAL_GATE: DecisionGateValues = {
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

function server(alias: string): McpServerView {
  return {
    alias,
    transport: 'stdio',
    exposure: 'all',
    description: null,
    skills_enabled: false,
    skills: [],
    skills_error: null,
    state: null,
    connection: { status: 'disconnected' },
    tools: '*',
    payload_max_bytes: 1024,
    result_max_bytes: 1024,
    tool_policies: null,
    default_tool_policy: null,
    advertised_tools: [{ name: 'tool', description: null, input_schema: null, exposed: true, policy: null }],
    bound_chats: [],
  } as unknown as McpServerView;
}

function chat(overrides: Partial<ChatEntry> = {}): ChatEntry {
  const saved = {
    topic_ids: ['12'],
    language: null,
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

function view(entry: ChatEntry): ChatsView {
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

function source(entry = chat(), servers?: McpServerView[]): ChatOptionsSource {
  return {
    chat: entry,
    view: view(entry),
    servers: servers === undefined ? undefined : { servers },
    globalGate: GLOBAL_GATE,
  };
}

function parse(entry: ChatEntry, mutate: (draft: ChatOptionsDraft) => ChatOptionsDraft, servers?: McpServerView[]) {
  const src = source(entry, servers);
  const fresh = freshChatOptionsDraft(src);
  return parseChatOptionsDraft({
    host: 'telegram',
    view: src.view,
    chat: entry,
    fresh,
    draft: mutate(fresh),
    servers: servers,
  });
}

describe('parseChatOptionsDraft', () => {
  test('an untouched draft sends nothing', () => {
    const parsed = parse(chat(), (draft) => draft);
    expect(parsed.changeCount).toBe(0);
    expect(parsed.changes).toEqual({});
    expect(parsed.invalid).toBe(false);
    expect(parsed.adoptable).toBe(true);
    expect(parsed.discardable).toBe(false);
  });

  test('only the basic section enters the body when only it changed', () => {
    const parsed = parse(chat(), (draft) => ({ ...draft, basic: { ...draft.basic, thinking: 'high' } }));
    expect(parsed.changes.settings).toMatchObject({ thinking_level: 'high', topic_ids: ['12'] });
    expect(parsed.sections.basic).toEqual({ changed: true, invalid: false });
    expect(parsed.sections.participation.changed).toBe(false);
    expect(parsed.changeCount).toBe(1);
  });

  test('a pending keyword is sent even before it is added', () => {
    const parsed = parse(chat(), (draft) => ({
      ...draft,
      participation: { ...draft.participation, keywordInput: '值班' },
    }));
    expect(parsed.changes.participation).toEqual({ trigger_keywords: ['值班'] });
  });

  test('switching to ask-only hides the keywords but keeps them', () => {
    const parsed = parse(chat(), (draft) => ({
      ...draft,
      participation: { ...draft.participation, mode: 'ask', keywords: ['值班'] },
    }));
    expect(parsed.changes.participation).toEqual({ ask_only: true, trigger_keywords: ['值班'] });
  });

  test('an empty custom schedule is invalid', () => {
    const parsed = parse(chat(), (draft) => ({ ...draft, participation: { ...draft.participation, mode: 'custom' } }));
    expect(parsed.sections.participation.invalid).toBe(true);
    expect(parsed.invalid).toBe(true);
  });

  test('an untouched probability keeps its stored precision', () => {
    expect(probabilityOf('33.33', 0.3333)).toBe(0.3333);
    expect(probabilityOf('33.33', 0.5)).toBeCloseTo(0.3333);
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        proactive_reply: { enabled: true, base_probability: 0.3333, increment: 0.1, hard_pity: 5 },
        effective_proactive_reply: { enabled: true, base_probability: 0.3333, increment: 0.1, hard_pity: 5 },
      },
    });
    const parsed = parse(entry, (draft) => ({ ...draft, proactive: { ...draft.proactive, mode: 'custom' } }));
    // The stored precision is preserved when the field is not touched.
    expect(parsed.changes.proactive_reply).toBeUndefined();
  });

  test('turning a set entry-gate field back off sends null', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        decision_gate: { enabled: true },
      },
    });
    const parsed = parse(entry, (draft) => ({
      ...draft,
      decisionGate: {
        overridden: { ...(draft.decisionGate?.overridden ?? {}), enabled: false },
        values: draft.decisionGate?.values ?? {},
      },
    }));
    expect(parsed.changes.decision_gate).toEqual({ enabled: null });
  });

  test('an unset entry-gate field is not sent as null', () => {
    const parsed = parse(chat(), (draft) => ({
      ...draft,
      decisionGate: {
        overridden: { ...(draft.decisionGate?.overridden ?? {}), enabled: false },
        values: draft.decisionGate?.values ?? {},
      },
    }));
    expect(parsed.changes.decision_gate).toBeUndefined();
  });

  test('turning group memory off sends enabled false', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        group_memory: { enabled: true, idle_minutes: 45 },
      },
    });
    const parsed = parse(entry, (draft) => ({ ...draft, groupMemory: { ...draft.groupMemory, enabled: false } }));
    expect(parsed.changes.group_memory).toEqual({ enabled: false });
  });

  test('an explicit MCP binding is validated and sent', () => {
    const servers = [server('srv')];
    const parsed = parse(
      chat(),
      (draft) => ({ ...draft, mcp: { mode: 'explicit', drafts: draft.mcp.drafts } }),
      servers,
    );
    expect(parsed.sections.mcp.invalid).toBe(true);
    const bound = parse(
      chat(),
      (draft) => ({
        ...draft,
        mcp: {
          mode: 'explicit',
          drafts: new Map([...draft.mcp.drafts].map(([key, value]) => [key, { ...value, bound: true }])),
        },
      }),
      servers,
    );
    expect(bound.changes.mcp).toMatchObject({ mode: 'explicit' });
  });
});
