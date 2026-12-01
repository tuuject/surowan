import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type Message } from '@earendil-works/pi-ai';
import { sql } from 'drizzle-orm';
import { expect, onTestFinished, test, vi } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { createDocumentTools } from '../../src/capabilities/document-tools.ts';
import { capability } from '../../src/capabilities/execute-tool.ts';
import { decodeContextMessage } from '../../src/context/codec.ts';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import { AgentRuntime } from '../../src/orchestration/agent-runtime/index.ts';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import { emptyDocSpaces } from '../../src/platform/doc-spaces.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { emptySystemResources } from '../../src/platform/system-resources.ts';
import { fauxRegistry, testConfigJsonc, testConfigStore, testTelegramRuntime, writeTestConfig } from '../helpers.ts';

const CHAT_ID = 123456789;
const EXECUTE_ID = 'execute:1';
const SEND_ID = 'send:1';
const MODEL_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-tool-call-ids-'));
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, (config) => {
      config.telegram!.bucket_window_seconds = 0;
      config.agent!.send_nudge_enabled = false;
    }),
  );
  const loaded = await loadConfig(configPath);
  const faux = fauxProvider({
    provider: 'agent',
    models: [{ id: 'agent-model', input: ['text'], contextWindow: 200_000, maxTokens: 32_768 }],
  });
  const configStore = await testConfigStore(loaded, fauxRegistry(faux));
  const store = await SqliteStore.open(loaded.config);
  const sends: string[] = [];
  const runtime = new AgentRuntime({
    store,
    configStore,
    secrets: new SecretStore(),
    ...testTelegramRuntime({
      sendMessage: async (_chatId, text) => {
        sends.push(text);
        return { message_id: 500 + sends.length, date: Math.floor(Date.now() / 1_000), chat: { id: CHAT_ID } };
      },
      sendSticker: async () => {
        throw new Error('No stickers in this test');
      },
    }),
    bot: { id: 999n, displayName: 'Surowan', username: 'surowan' },
    systemResources: emptySystemResources(),
    capabilityTools: (context) =>
      createDocumentTools({ store, context, spaces: emptyDocSpaces() }).map((tool) => capability(tool, false)),
  });
  const ingestion = new TelegramIngestion(store, configStore, { id: 999 });
  const scheduler = new BucketScheduler(store, configStore, (id, snapshot, signal) =>
    runtime.run(id, snapshot, signal),
  );
  onTestFinished(async () => {
    await scheduler.stop();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  scheduler.start();
  return { store, faux, sends, ingestion, scheduler };
}

function listDocuments() {
  return fauxToolCall('execute', { action: 'call', tool: 'list_documents', input: {} }, { id: EXECUTE_ID });
}

async function runInvocation(f: Awaited<ReturnType<typeof fixture>>, messageId: number) {
  const received = new Date();
  f.ingestion.ingest(
    {
      update_id: messageId,
      message: {
        message_id: messageId,
        date: Math.floor(received.getTime() / 1_000),
        chat: { id: CHAT_ID, type: 'private', first_name: 'Owner' },
        from: { id: 42, is_bot: false, first_name: 'Alice' },
        text: `Batch ${messageId}`,
      },
    },
    received,
  );
  const [id] = f.scheduler.processDue(received);
  if (id === undefined) {
    throw new Error('Expected a due invocation');
  }
  f.scheduler.wake();
  const outcome = () =>
    f.store.orm.get<{ id: bigint; state: string; completion_reason: string | null; tool_calls_used: bigint }>(
      sql`SELECT id, state, completion_reason, tool_calls_used FROM invocations WHERE id = ${id}`,
    );
  await expect.poll(() => outcome()?.completion_reason, { timeout: 5_000 }).not.toBeNull();
  return outcome();
}

test('reused provider IDs stay paired and audited across turns and invocations', async () => {
  const f = await fixture();
  let secondRequest: readonly Message[] = [];
  f.faux.setResponses([
    fauxAssistantMessage([listDocuments(), fauxToolCall('send', { text: 'first send' }, { id: SEND_ID })], {
      stopReason: 'toolUse',
    }),
    (context) => {
      secondRequest = context.messages;
      return fauxAssistantMessage(fauxToolCall('execute', { action: 'search', query: 'typing' }, { id: EXECUTE_ID }), {
        stopReason: 'toolUse',
      });
    },
    fauxAssistantMessage(''),
    fauxAssistantMessage([listDocuments(), fauxToolCall('send', { text: 'second send' }, { id: SEND_ID })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage(''),
  ]);
  const first = await runInvocation(f, 10);
  const second = await runInvocation(f, 11);
  expect(first).toMatchObject({ state: 'completed', completion_reason: 'completed', tool_calls_used: 3n });
  expect(second).toMatchObject({ state: 'completed', completion_reason: 'completed', tool_calls_used: 2n });

  const audit = f.store.orm.all<{
    invocation_id: bigint;
    tool_call_id: string;
    tool_name: string;
    state: string;
    error_code: string | null;
  }>(sql`SELECT invocation_id, tool_call_id, tool_name, state, error_code FROM tool_calls ORDER BY id`);
  expect.soft(f.store.orm.all(sql`SELECT text FROM agent_messages WHERE text LIKE '%UNIQUE constraint%'`)).toEqual([]);
  expect(audit.map((row) => [row.invocation_id, row.tool_name, row.state, row.error_code])).toEqual([
    [first?.id, 'execute', 'success', null],
    [first?.id, 'list_documents', 'success', null],
    [first?.id, 'send', 'success', null],
    [first?.id, 'execute', 'success', null],
    [second?.id, 'execute', 'success', null],
    [second?.id, 'list_documents', 'success', null],
    [second?.id, 'send', 'success', null],
  ]);
  expect(f.sends).toEqual(['first send', 'second send']);
  expect(new Set(audit.map((row) => row.tool_call_id)).size).toBe(audit.length);
  const topLevel = audit.filter((row) => row.tool_name !== 'list_documents');
  const ids = topLevel.map((row) => row.tool_call_id);
  for (const id of ids) {
    expect(id).toMatch(MODEL_ID_PATTERN);
  }
  expect(audit[1]?.tool_call_id).toBe(`${audit[0]?.tool_call_id}:list_documents`);
  expect(audit[5]?.tool_call_id).toBe(`${audit[4]?.tool_call_id}:list_documents`);
  expect(
    f.store.orm
      .all<{ provider_tool_call_id: string | null }>(sql`SELECT provider_tool_call_id FROM tool_calls ORDER BY id`)
      .map((row) => row.provider_tool_call_id),
  ).toEqual([EXECUTE_ID, null, SEND_ID, EXECUTE_ID, EXECUTE_ID, null, SEND_ID]);

  const saved = f.store.orm.all<{ seq: bigint; role: string; payload_json: string }>(
    sql`SELECT seq, role, payload_json FROM context_messages WHERE evicted_at IS NULL ORDER BY seq`,
  );
  const messages = saved.map((row) => decodeContextMessage(row.payload_json));
  const assistantIds = (transcript: readonly Message[]) =>
    transcript.flatMap((message) =>
      message.role === 'assistant'
        ? message.content.flatMap((block) => (block.type === 'toolCall' ? [block.id] : []))
        : [],
    );
  const resultIds = (transcript: readonly Message[]) =>
    transcript.flatMap((message) => (message.role === 'toolResult' ? [message.toolCallId] : []));
  expect(assistantIds(messages)).toEqual(ids);
  expect(resultIds(messages)).toEqual(ids);
  expect(assistantIds(secondRequest)).toEqual(ids.slice(0, 2));
  expect(resultIds(secondRequest)).toEqual(ids.slice(0, 2));
  const agentResults = f.store.orm.all<{ tool_call_id: string; text: string }>(
    sql`SELECT tool_call_id, text FROM agent_messages WHERE role = 'tool_result' ORDER BY id`,
  );
  expect(agentResults.map((row) => row.tool_call_id)).toEqual(ids);
  expect(f.store.orm.get(sql`SELECT head_seq FROM conversation_contexts`)).toEqual({ head_seq: saved[0]?.seq });
  const refs = f.store.orm.all<{ ref: string; source_seq: bigint }>(
    sql`SELECT ref, source_seq FROM context_refs WHERE ref IN ('reply:10', 'reply:11') ORDER BY source_seq`,
  );
  expect(refs).toEqual([
    { ref: 'reply:10', source_seq: saved.find((row) => row.role === 'user')?.seq },
    { ref: 'reply:11', source_seq: saved.findLast((row) => row.role === 'user')?.seq },
  ]);
});

test.each(['send', 'list_documents'])(
  'keeps an unexpected %s audit write failure out of model results',
  async (tool) => {
    const f = await fixture();
    const privateError = 'private SQLite tool audit failure';
    f.store.db.exec(`CREATE TRIGGER fail_tool_audit BEFORE INSERT ON tool_calls WHEN NEW.tool_name = '${tool}'
    BEGIN SELECT RAISE(ABORT, '${privateError}'); END;`);
    const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => logger.mockRestore());
    let result: Message | undefined;
    f.faux.setResponses([
      fauxAssistantMessage(
        tool === 'send' ? fauxToolCall('send', { text: 'blocked send' }, { id: SEND_ID }) : listDocuments(),
        {
          stopReason: 'toolUse',
        },
      ),
      (context) => {
        result = context.messages.findLast((message) => message.role === 'toolResult');
        return fauxAssistantMessage('');
      },
    ]);
    const invocation = await runInvocation(f, 10);
    expect(result).toMatchObject({ role: 'toolResult', isError: true });
    expect(JSON.stringify(result)).not.toContain(privateError);
    const modelText = 'Tool execution failed due to an internal error.';
    expect(result).toMatchObject({ content: [{ type: 'text', text: modelText }] });
    const auditMessage = f.store.orm.get<{ tool_call_id: string; text: string }>(
      sql`SELECT tool_call_id, text FROM agent_messages WHERE role = 'tool_result'`,
    );
    expect(auditMessage?.text).toBe(modelText);
    expect(logger.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual(
      expect.objectContaining({
        event: 'tool_execution_failed',
        invocation_id: invocation?.id.toString(),
        tool_call_id: auditMessage?.tool_call_id,
        tool_name: tool === 'send' ? 'send' : 'execute',
        error: expect.stringContaining(privateError),
      }),
    );
    expect(f.sends).toEqual([]);
    expect(f.store.orm.all(sql`SELECT tool_name, state, error_code FROM tool_calls`)).toEqual(
      tool === 'send' ? [] : [{ tool_name: 'execute', state: 'error', error_code: 'internal_tool_error' }],
    );
  },
);

test('keeps the wording of expected send rejections and capability errors', async () => {
  const f = await fixture();
  f.faux.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall('send', { text: 'blocked send', reply_to_message_id: '99' }, { id: SEND_ID }),
        fauxToolCall(
          'execute',
          { action: 'call', tool: 'list_documents', input: { space: 'missing' } },
          { id: EXECUTE_ID },
        ),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(''),
  ]);
  await runInvocation(f, 10);
  expect(f.store.orm.all(sql`SELECT text FROM agent_messages WHERE role = 'tool_result' ORDER BY id`)).toEqual([
    { text: 'reply_to_message_id is not visible in this conversation context' },
    {
      text: 'execute.call list_documents failed: list_documents failed: unknown_space (No such document space: missing)',
    },
  ]);
  expect(f.store.orm.all(sql`SELECT tool_name, state, error_code FROM tool_calls ORDER BY id`)).toEqual([
    { tool_name: 'send', state: 'error', error_code: 'reply_not_visible' },
    { tool_name: 'execute', state: 'error', error_code: 'capability_error' },
    { tool_name: 'list_documents', state: 'error', error_code: 'unknown_space' },
  ]);
});
