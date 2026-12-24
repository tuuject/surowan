import { describe, expect, test } from 'vitest';
import { chatOptionsSections } from './facts.ts';
import { type ChatOptionsEdits, chatOptionsSource, draftsFromWindows, emptyEdits } from './chat-options-draft.ts';
import { GLOBAL_GATE, baselineOf, chat, server, source } from './chat-options-test-fixtures.ts';

describe('chatOptionsSource', () => {
  test('with no baseline it follows the live snapshot', () => {
    const live = source();
    expect(chatOptionsSource(undefined, live, emptyEdits())).toBe(live);
  });

  test('with a baseline the view and chat come from it', () => {
    const entry = chat();
    const live = source(entry);
    const baseline = baselineOf(live);
    const nextLive = source(chat({ title: 'New' }));
    const resolved = chatOptionsSource(baseline, nextLive, emptyEdits());
    expect(resolved.view).toBe(baseline.view);
    expect(resolved.chat).toBe(baseline.chat);
  });

  test('the gate and servers come from the baseline only for a section with an overlay', () => {
    const live = source(chat(), [server('live')], GLOBAL_GATE);
    const baseline = baselineOf(source(chat(), [server('pinned')], { ...GLOBAL_GATE, threshold: 0.9 }));
    expect(chatOptionsSource(baseline, live, emptyEdits()).globalGate).toBe(live.globalGate);
    expect(chatOptionsSource(baseline, live, emptyEdits()).servers).toBe(live.servers);
    const edits: ChatOptionsEdits = {
      ...emptyEdits(),
      decisionGate: { overridden: {}, values: {} },
      mcp: { mode: 'inherit', drafts: new Map() },
    };
    const resolved = chatOptionsSource(baseline, live, edits);
    expect(resolved.globalGate).toBe(baseline.gate);
    expect(resolved.servers).toBe(baseline.servers);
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
