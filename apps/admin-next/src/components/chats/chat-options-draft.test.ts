import { describe, expect, test } from 'vitest';
import type { ChatEntry, ChatsView } from '@/lib/api/chats.ts';
import type { DecisionGateValues } from '@/lib/api/decision-gate.ts';
import type { McpServerView } from '@/lib/api/mcp-servers.ts';
import { chatOptionsSections } from './facts.ts';
import {
  type ChatOptionsBaseline,
  type ChatOptionsEdits,
  type ChatOptionsSource,
  type DecisionGateDraft,
  type McpDraft,
  baselineSource,
  draftsFromWindows,
  emptyEdits,
  freshBasicDraft,
  freshDecisionGateDraft,
  freshMcpDraft,
  freshParticipationDraft,
  isSectionUnchanged,
  probabilityOf,
} from './chat-options-draft.ts';
import { parseChatOptions } from './chat-options-parse.ts';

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

function source(
  entry = chat(),
  servers?: McpServerView[],
  globalGate: DecisionGateValues | undefined = GLOBAL_GATE,
): ChatOptionsSource {
  return { chat: entry, view: view(entry), servers: servers === undefined ? undefined : { servers }, globalGate };
}

function baselineOf(src: ChatOptionsSource, overrides: Partial<ChatOptionsBaseline> = {}): ChatOptionsBaseline {
  return {
    revision: src.view.revision,
    view: src.view,
    chat: src.chat,
    gate: src.globalGate,
    servers: src.servers,
    ...overrides,
  };
}

function parse(src: ChatOptionsSource, edits: Partial<ChatOptionsEdits>, overrides: Partial<ChatOptionsBaseline> = {}) {
  return parseChatOptions({
    host: 'telegram',
    baseline: baselineOf(src, overrides),
    edits: { ...emptyEdits(), ...edits },
  });
}

describe('parseChatOptions', () => {
  test('no edits send nothing and never invalidate the page', () => {
    const parsed = parse(source(), {});
    expect(parsed.changeCount).toBe(0);
    expect(parsed.changes).toEqual({});
    expect(parsed.invalid).toBe(false);
  });

  test('an edited section that is not the model catalog still saves', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        provider: 'missing',
        model: 'gone',
        thinking_level: 'low',
      },
    });
    const src = source(entry);
    const participation = freshParticipationDraft(src);
    const parsed = parse(src, { participation: { ...participation, keywordInput: '值班' } });
    expect(parsed.changes.participation).toEqual({ trigger_keywords: ['值班'] });
    expect(parsed.changes.settings).toBeUndefined();
    expect(parsed.invalid).toBe(false);
  });

  test('a late MCP list leaves the section unavailable but the rest saves', () => {
    const src = source(chat(), undefined);
    expect(freshMcpDraft(src)).toBeNull();
    const parsed = parse(src, { basic: { topicIds: '', language: '', model: 'inherit', thinking: 'high' } });
    expect(parsed.changes.settings).toMatchObject({ thinking_level: 'high' });
    expect(parsed.sections.mcp).toEqual({ changed: false, invalid: false });
  });

  test('a gate pinned at its own first edit is parsed, not silently dropped', () => {
    const entry = chat();
    const src = source(entry);
    // The baseline was pinned before the gate loaded.
    const early = baselineOf(src, { gate: undefined });
    const fresh = freshDecisionGateDraft(baselineSource({ ...early, gate: GLOBAL_GATE })) as DecisionGateDraft;
    const edited: DecisionGateDraft = {
      ...fresh,
      overridden: { ...fresh.overridden, enabled: true },
      values: { ...fresh.values, enabled: true },
    };
    // Without the pin the overlay exists but has no data: it is invalid, never ignored.
    const unpinned = parseChatOptions({
      host: 'telegram',
      baseline: early,
      edits: { ...emptyEdits(), decisionGate: edited },
    });
    expect(unpinned.sections.decisionGate.invalid).toBe(true);
    // With the pin the edit is sent.
    const pinned = parseChatOptions({
      host: 'telegram',
      baseline: { ...early, gate: GLOBAL_GATE },
      edits: { ...emptyEdits(), decisionGate: edited },
    });
    expect(pinned.changes.decision_gate).toEqual({ enabled: true });
  });

  test('an MCP overlay with no pinned list is invalid, not silently dropped', () => {
    const src = source(chat(), undefined);
    const parsed = parse(src, { mcp: { mode: 'none', drafts: new Map() } });
    expect(parsed.sections.mcp.invalid).toBe(true);
  });

  test('a pending keyword is sent even before it is added', () => {
    const src = source();
    const participation = freshParticipationDraft(src);
    const parsed = parse(src, { participation: { ...participation, keywordInput: '值班' } });
    expect(parsed.changes.participation).toEqual({ trigger_keywords: ['值班'] });
  });

  test('switching to ask-only keeps the Chat keywords', () => {
    const src = source();
    const participation = freshParticipationDraft(src);
    const parsed = parse(src, { participation: { ...participation, mode: 'ask', keywords: ['值班'] } });
    expect(parsed.changes.participation).toEqual({ ask_only: true, trigger_keywords: ['值班'] });
  });

  test('an empty custom schedule and an all-off weekday row are invalid', () => {
    const src = source();
    const participation = freshParticipationDraft(src);
    expect(parse(src, { participation: { ...participation, mode: 'custom' } }).sections.participation.invalid).toBe(
      true,
    );
    const row = {
      key: 'new-1',
      start: '09:00',
      end: '18:00',
      endMidnight: false,
      days: [false, false, false, false, false, false, false],
    };
    expect(
      parse(src, { participation: { ...participation, mode: 'custom', drafts: [row] } }).sections.participation.invalid,
    ).toBe(true);
  });

  test('a half-typed window row keeps the overlay instead of being called unchanged', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        participation: { active_windows: [{ start: '09:00', end: '18:00' }] },
      },
    });
    const src = source(entry);
    const fresh = freshParticipationDraft(src);
    // Clearing the start time leaves a row `windowsFromDrafts` would filter out.
    const edited = {
      ...fresh,
      mode: 'custom' as const,
      drafts: [
        ...fresh.drafts,
        { key: 'new-1', start: '', end: '18:00', endMidnight: false, days: [true, true, true, true, true, true, true] },
      ],
    };
    const parsed = parse(src, { participation: edited });
    expect(parsed.sections.participation.invalid).toBe(true);
    // The parsed body is unchanged, but the overlay is kept (see the direct
    // comparison test below) so the half-typed row does not disappear.
    expect(parsed.sections.participation.changed).toBe(false);
  });

  test('a half-typed row is not the same participation draft', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        participation: { active_windows: [{ start: '09:00', end: '18:00' }] },
      },
    });
    const src = source(entry);
    const fresh = freshParticipationDraft(src);
    const edited = {
      ...fresh,
      drafts: [
        ...fresh.drafts,
        { key: 'new-1', start: '', end: '18:00', endMidnight: false, days: [true, true, true, true, true, true, true] },
      ],
    };
    expect(isSectionUnchanged('participation', edited, fresh)).toBe(false);
  });

  test('ask-only keeps the Chat own windows for switching to custom', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        participation: { ask_only: true, active_windows: [{ start: '09:00', end: '18:00' }] },
      },
    });
    const fresh = freshParticipationDraft(source(entry));
    expect(fresh.mode).toBe('ask');
    expect(fresh.drafts).toHaveLength(1);
    expect(fresh.drafts[0]).toMatchObject({ start: '09:00', end: '18:00' });
  });

  test('a re-spaced topic list is not sent', () => {
    const entry = chat({
      saved: { ...(chat().saved as NonNullable<ChatEntry['saved']>), topic_ids: ['1', '2'] },
    });
    const src = source(entry);
    const fresh = freshBasicDraft(entry);
    const parsed = parse(src, { basic: { ...fresh, topicIds: '1,2' } });
    expect(parsed.changes.settings).toBeUndefined();
    expect(parsed.sections.basic.changed).toBe(false);
  });

  test('group memory off → on → off is not sent', () => {
    const entry = chat({
      saved: { ...(chat().saved as NonNullable<ChatEntry['saved']>), group_memory: { enabled: false } },
    });
    const src = source(entry);
    const parsed = parse(src, { groupMemory: { enabled: false, idleMinutes: '45', thirtyHourClock: 'off' } });
    expect(parsed.changes.group_memory).toBeUndefined();
    expect(parsed.sections.groupMemory.changed).toBe(false);
  });

  test('proactive off → custom → off does not overwrite the stored probabilities', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        proactive_reply: { enabled: false },
        effective_proactive_reply: { enabled: false, base_probability: 0.33, increment: 0.1, hard_pity: 5 },
      },
    });
    const src = source(entry);
    const parsed = parse(src, { proactive: { mode: 'off', base: '33', increment: '10', pity: '5' } });
    expect(parsed.changes.proactive_reply).toBeUndefined();
    expect(parsed.sections.proactive.changed).toBe(false);
  });

  test('an untouched probability keeps its stored precision', () => {
    expect(probabilityOf('33.33', 0.3333)).toBe(0.3333);
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        proactive_reply: { enabled: true, base_probability: 0.3333, increment: 0.1, hard_pity: 5 },
        effective_proactive_reply: { enabled: true, base_probability: 0.3333, increment: 0.1, hard_pity: 5 },
      },
    });
    const src = source(entry);
    const parsed = parse(src, { proactive: { mode: 'custom', base: '33.33', increment: '10', pity: '5' } });
    expect(parsed.changes.proactive_reply).toBeUndefined();
  });

  test('an untouched numeric gate override is not sent', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        decision_gate: { enabled: true, threshold: 0.8, instructions: '  Ask.  ' },
      },
    });
    const src = source(entry);
    const fresh = freshDecisionGateDraft(src) as DecisionGateDraft;
    const parsed = parse(src, { decisionGate: { ...fresh } });
    expect(parsed.changes.decision_gate).toBeUndefined();
    expect(parsed.sections.decisionGate.changed).toBe(false);
  });

  test('an untouched whitespace-only gate field does not block another gate field', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        decision_gate: { enabled: true, instructions: '  Ask.  ' },
      },
    });
    const src = source(entry);
    const fresh = freshDecisionGateDraft(src) as DecisionGateDraft;
    const parsed = parse(src, {
      decisionGate: {
        ...fresh,
        overridden: { ...fresh.overridden, threshold: true },
        values: { ...fresh.values, threshold: '0.9' },
      },
    });
    expect(parsed.sections.decisionGate.invalid).toBe(false);
    expect(parsed.changes.decision_gate).toEqual({ threshold: 0.9 });
  });

  test('turning a set entry-gate field back off sends null, an unset one sends nothing', () => {
    const entry = chat({
      saved: { ...(chat().saved as NonNullable<ChatEntry['saved']>), decision_gate: { enabled: true } },
    });
    const src = source(entry);
    const fresh = freshDecisionGateDraft(src) as DecisionGateDraft;
    const off = { ...fresh, overridden: { ...fresh.overridden, enabled: false } };
    expect(parse(src, { decisionGate: off }).changes.decision_gate).toEqual({ enabled: null });
    const unset = source();
    const unsetFresh = freshDecisionGateDraft(unset) as DecisionGateDraft;
    const unsetOff = { ...unsetFresh, overridden: { ...unsetFresh.overridden, enabled: false } };
    expect(parse(unset, { decisionGate: unsetOff }).changes.decision_gate).toBeUndefined();
  });

  test('turning group memory off sends enabled false', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        group_memory: { enabled: true, idle_minutes: 45 },
      },
    });
    const src = source(entry);
    const parsed = parse(src, { groupMemory: { enabled: false, idleMinutes: '45', thirtyHourClock: 'off' } });
    expect(parsed.changes.group_memory).toEqual({ enabled: false });
  });

  test('an explicit MCP binding is validated and sent', () => {
    const servers = [server('srv')];
    const src = source(chat(), servers);
    const fresh = freshMcpDraft(src) as McpDraft;
    const explicit: McpDraft = { mode: 'explicit', drafts: fresh.drafts };
    expect(parse(src, { mcp: explicit }).sections.mcp.invalid).toBe(true);
    const bound: McpDraft = {
      mode: 'explicit',
      drafts: new Map([...fresh.drafts].map(([key, value]) => [key, { ...value, bound: true }])),
    };
    expect(parse(src, { mcp: bound }).changes.mcp).toMatchObject({ mode: 'explicit' });
  });

  test('editing a visible server keeps a saved binding whose alias is missing from the list', () => {
    const entry = chat({
      saved: {
        ...(chat().saved as NonNullable<ChatEntry['saved']>),
        mcp: [
          { server: 'A', tools: ['t'] },
          { server: 'B', tools: ['u'], tool_policies: [{ name: 'u', read_only: true, timeout_seconds: 5 }] },
        ],
      },
    });
    const src = source(entry, [server('A')]);
    const fresh = freshMcpDraft(src) as McpDraft;
    expect(fresh.drafts.has('B')).toBe(true);
    // The section merges the edit into the full map, so B survives.
    const edited: McpDraft = {
      mode: 'explicit',
      drafts: new Map(
        [...fresh.drafts].map(([alias, value]) =>
          alias === 'A' ? [alias, { ...value, allTools: true }] : [alias, value],
        ),
      ),
    };
    const parsed = parse(src, { mcp: edited });
    expect(parsed.changes.mcp).toMatchObject({
      mode: 'explicit',
      bindings: expect.arrayContaining([
        expect.objectContaining({
          server: 'B',
          tools: ['u'],
          tool_policies: [{ name: 'u', read_only: true, timeout_seconds: 5 }],
        }),
      ]),
    });
  });
});

describe('window keys', () => {
  test('stored rows get deterministic keys, added rows a separate namespace', () => {
    const windows = [{ start: '09:00', end: '18:00' }];
    expect(draftsFromWindows(windows).map((row) => row.key)).toEqual(['saved-0']);
    expect(draftsFromWindows(windows).map((row) => row.key)).toEqual(['saved-0']);
  });
});

describe('chatOptionsSections', () => {
  test('a private chat has only basics and MCP', () => {
    const entry = chat({ id: '123456789', type: 'private' });
    expect(chatOptionsSections(entry)).toEqual(['basic', 'mcp']);
  });

  test('a Telegram group has every section; a Discord channel has no gate or proactive', () => {
    expect(chatOptionsSections(chat())).toEqual([
      'basic',
      'participation',
      'proactive',
      'decisionGate',
      'groupMemory',
      'mcp',
    ]);
    expect(chatOptionsSections(chat({ host_kind: 'discord', id: '1122334455667788990' }))).toEqual([
      'basic',
      'participation',
      'groupMemory',
      'mcp',
    ]);
  });
});
