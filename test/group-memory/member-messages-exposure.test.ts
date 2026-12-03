import { drizzle } from 'drizzle-orm/better-sqlite3';
import { expect, test } from 'vitest';
import { createGroupMemoryReadTools } from '../../src/context/group-memory/tools/index.ts';
import * as schema from '../../src/store/schema/index.ts';
import { auditRows, runTool, seedInvocation, toolNamed } from '../memo/fixtures.ts';
import { groupMemoryFixture, groupMemoryReadEnvironment, seedMessage } from './fixtures.ts';

test('the raw tools work with group memory off', async () => {
  const f = await groupMemoryFixture({ enabled: false });
  try {
    seedMessage(f.store, f, {
      telegramMessageId: 500,
      date: new Date('2026-11-18T10:00:00.000Z'),
      text: 'still stored',
      senderName: 'Natu',
      senderTelegramId: 11,
    });
    const invocationId = seedInvocation(f.store, f.conversationId);
    const tools = createGroupMemoryReadTools(groupMemoryReadEnvironment(f, invocationId));
    expect(tools.map((tool) => tool.name)).toEqual(['read_group_messages', 'search_member_messages']);
    const found = await runTool(toolNamed(tools, 'search_member_messages'), 'call-off', { member: 'uid:11' });
    expect(found.text).toContain('still stored');
    expect(auditRows(f.store, invocationId)).toEqual([
      { toolCallId: 'call-off', toolName: 'search_member_messages', state: 'success', errorCode: null },
    ]);
  } finally {
    await f.close();
  }
});

test('the member query rides the sender index instead of scanning the Chat', async () => {
  const f = await groupMemoryFixture();
  try {
    for (let index = 0; index < 30; index += 1) {
      seedMessage(f.store, f, {
        telegramMessageId: 700 + index,
        date: new Date(`2026-11-18T10:00:${String(index).padStart(2, '0')}.000Z`),
        text: `message ${index}`,
        senderName: index % 2 === 0 ? 'Natu' : 'tcdw',
        senderTelegramId: index % 2 === 0 ? 11 : 12,
      });
    }
    const plans: string[] = [];
    const orm = drizzle(f.store.db, {
      schema,
      logger: {
        logQuery(query, params) {
          plans.push(
            ...f.store.db
              .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${query}`)
              .all(...params)
              .map((row) => row.detail),
          );
        },
      },
    });
    const invocationId = seedInvocation(f.store, f.conversationId);
    const base = groupMemoryReadEnvironment(f, invocationId);
    const tools = createGroupMemoryReadTools({
      ...base,
      store: { orm, transaction: (work) => f.store.transaction(work) },
    });
    const found = await runTool(toolNamed(tools, 'search_member_messages'), 'call-plan', { member: 'uid:11' });
    expect(found.details).toEqual({ count: 15 });
    const filtered = await runTool(toolNamed(tools, 'search_member_messages'), 'call-plan-filtered', {
      member: 'uid:11',
      keywords: ['message 2'],
      since: '2026-11-18',
      until: '2026-11-18',
    });
    expect(filtered.details).toEqual({ count: 6 });
    expect(plans.some((detail) => detail.includes('message_revisions_sender_idx'))).toBe(true);
    expect(plans.filter((detail) => /^SCAN m\b/.test(detail))).toEqual([]);
    expect(plans.filter((detail) => /^SCAN (?:message_revisions|r)\b/.test(detail))).toEqual([]);
  } finally {
    await f.close();
  }
});
