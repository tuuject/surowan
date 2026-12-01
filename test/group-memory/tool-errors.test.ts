import { fauxAssistantMessage, fauxToolCall, type ToolResultMessage } from '@earendil-works/pi-ai';
import { expect, test } from 'vitest';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import { AgentRuntime } from '../../src/orchestration/agent-runtime/index.ts';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import { emptySystemResources } from '../../src/platform/system-resources.ts';
import { testTelegramRuntime } from '../helpers.ts';
import { auditRows } from '../memo/fixtures.ts';
import { groupMemoryFixture } from './fixtures.ts';

test('search_group_memory returns the calendar validation error to the model and audits the rejection', async () => {
  const f = await groupMemoryFixture({ faux: true });
  try {
    const received = new Date();
    const ingestion = new TelegramIngestion(f.store, f.configStore, { id: 999 });
    ingestion.ingest(
      {
        update_id: 10,
        message: {
          message_id: 10,
          date: Math.floor(received.getTime() / 1_000),
          chat: { id: Number(f.telegramChatId), type: 'supergroup', title: 'Test group' },
          from: { id: 42, is_bot: false, first_name: 'Alice' },
          text: 'Look up our conversation from the end of February',
        },
      },
      received,
    );
    const scheduler = new BucketScheduler(f.store, f.configStore, async () => ({ state: 'completed', reason: 'done' }));
    const [invocationId] = scheduler.processDue(new Date(received.getTime() + 15_000));
    if (invocationId === undefined || f.faux === undefined) {
      throw new Error('Expected a due invocation and a Faux Provider');
    }
    let result: ToolResultMessage | undefined;
    f.faux.setResponses([
      fauxAssistantMessage(fauxToolCall('search_group_memory', { date: '2026-02-30' }), { stopReason: 'toolUse' }),
      ({ messages }) => {
        result = messages.findLast((message) => message.role === 'toolResult');
        return fauxAssistantMessage('');
      },
    ]);
    const unexpectedSend = async (): Promise<never> => {
      throw new Error('Group memory search should not send to the chat');
    };
    const runtime = new AgentRuntime({
      store: f.store,
      configStore: f.configStore,
      secrets: f.secrets,
      ...testTelegramRuntime({ sendMessage: unexpectedSend, sendSticker: unexpectedSend }, { scope: 'group' }),
      bot: { id: 999n, displayName: 'Surowan', username: null },
      systemResources: emptySystemResources(),
    });
    expect(await runtime.run(invocationId, f.configStore.beginInvocation(), new AbortController().signal)).toEqual({
      state: 'completed',
      reason: 'completed',
    });
    expect(result).toMatchObject({
      role: 'toolResult',
      isError: true,
      content: [{ type: 'text', text: 'Invalid day: 2026-02-30' }],
    });
    expect(auditRows(f.store, invocationId)).toEqual([
      {
        toolCallId: result?.toolCallId,
        toolName: 'search_group_memory',
        state: 'error',
        errorCode: 'group_memory_search_error',
      },
    ]);
  } finally {
    await f.close();
  }
});
