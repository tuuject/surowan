import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import type { Update } from 'grammy/types';
import { afterAll, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { bundledManualSpace, FileSystemDocSpaces } from '../../src/adapters/local-monolith/doc-spaces.ts';
import { createDocumentTools } from '../../src/capabilities/document-tools.ts';
import { capability } from '../../src/capabilities/execute-tool.ts';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import { AgentRuntime } from '../../src/orchestration/agent-runtime/index.ts';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import { PRODUCT_KNOWLEDGE_EN, PRODUCT_KNOWLEDGE_ZH } from '../../src/platform/product-knowledge.ts';
import { RuntimeConfigurationStore } from '../../src/platform/runtime-config.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { emptySystemResources } from '../../src/platform/system-resources.ts';
import { fauxRegistry, testConfigJsonc, testTelegramRuntime, writeTestConfig } from '../helpers.ts';

const directories: string[] = [];
afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function updateOf(updateId: number, messageId: number, text: string): Update {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: 1_700_000_000 + messageId,
      chat: { id: 123456789, type: 'private', first_name: 'Owner' },
      from: { id: 42, is_bot: false, first_name: 'Alice' },
      text,
    },
  };
}

function lastToolText(messages: readonly { readonly role: string; readonly content?: unknown }[]): string {
  const result = [...messages].reverse().find((message) => message.role === 'toolResult');
  if (result === undefined || !Array.isArray(result.content)) {
    throw new Error('Expected a tool result');
  }
  return result.content
    .filter((block: { type?: string; text?: string }) => block.type === 'text')
    .map((block: { text?: string }) => block.text ?? '')
    .join('');
}

test('a hot language change does not alter the running invocation prompt or manual; the next invocation uses the new language', async () => {
  const directory = await tempDir('surowan-runtime-language-');
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, (config) => {
      config.telegram.bucket_window_seconds = 0;
      config.agent!.send_nudge_enabled = false;
      config.agent!.context!.idle_grace_seconds = 0;
      const chat = config.telegram.chats[0];
      if (chat === undefined) {
        throw new Error('Expected a chat fixture');
      }
      chat.language = 'en-US';
    }),
  );
  const loaded = await loadConfig(configPath);
  const faux = fauxProvider({
    provider: 'agent',
    models: [{ id: 'agent-model', input: ['text'], contextWindow: 200_000, maxTokens: 32_768, reasoning: true }],
  });
  const configStore = new RuntimeConfigurationStore({
    config: loaded.config,
    hash: loaded.hash,
    ...fauxRegistry(faux),
  });
  const store = await SqliteStore.open(loaded.config);
  const docRoot = await tempDir('surowan-runtime-manual-');
  await mkdir(join(docRoot, 'en'), { recursive: true });
  await writeFile(join(docRoot, 'en', 'index.md'), '# English manual\n');
  await mkdir(join(docRoot, 'zh'), { recursive: true });
  await writeFile(join(docRoot, 'zh', 'index.md'), '# 中文手册\n');
  const spaces = await FileSystemDocSpaces.load([bundledManualSpace(docRoot)]);
  const ingestion = new TelegramIngestion(store, configStore, { id: 999 });
  const scheduler = new BucketScheduler(store, configStore, async () => ({ state: 'completed', reason: 'done' }));
  const runtime = new AgentRuntime({
    store,
    configStore,
    secrets: new SecretStore(),
    ...testTelegramRuntime({
      sendMessage: async () => ({ message_id: 500, date: 1_700_000_000, chat: { id: 123456789 } }),
      sendSticker: async () => ({ message_id: 501, date: 1_700_000_000, chat: { id: 123456789 } }),
    }),
    bot: { id: 999n, displayName: 'Surowan', username: 'surowan' },
    systemResources: emptySystemResources(),
    capabilityTools: (context) =>
      createDocumentTools({ store, spaces, context }).map((tool) => capability(tool, false)),
  });
  const readManual = () =>
    fauxAssistantMessage(
      fauxToolCall('execute', { action: 'call', tool: 'read_document', input: { space: 'manual', path: 'index.md' } }),
      {
        stopReason: 'toolUse',
      },
    );
  const runNext = async (updateId: number, text: string): Promise<bigint> => {
    const received = new Date('2026-08-15T00:00:00.000Z');
    ingestion.ingest(updateOf(updateId, 10 + updateId, text), received);
    const [invocationId] = scheduler.processDue(new Date(received.getTime() + 15_000));
    if (invocationId === undefined) {
      throw new Error('Expected a due invocation');
    }
    const outcome = await runtime.run(invocationId, configStore.beginInvocation(), new AbortController().signal);
    expect(outcome).toEqual({ state: 'completed', reason: 'completed' });
    store.db.prepare("UPDATE invocations SET state = 'completed' WHERE id = ?").run(invocationId);
    store.db
      .prepare("UPDATE buckets SET state = 'completed' WHERE id = (SELECT bucket_id FROM invocations WHERE id = ?)")
      .run(invocationId);
    return invocationId;
  };
  try {
    const prompts: string[] = [];
    const toolTexts: string[] = [];
    faux.setResponses([
      (context) => {
        prompts.push(getCurrentSystemPrompt(context.messages));
        const current = configStore.current();
        const next = {
          ...current.config,
          telegram: {
            ...current.config.telegram,
            chats: current.config.telegram.chats.map((chat) => ({ ...chat, language: 'zh-CN' as const })),
          },
        };
        configStore.publish({ config: next, hash: 'zh', models: current.models, visionModel: current.visionModel });
        return readManual();
      },
      (context) => {
        toolTexts.push(lastToolText(context.messages));
        return fauxAssistantMessage('first done');
      },
    ]);
    await runNext(1, 'first');
    expect(prompts[0]).toContain(PRODUCT_KNOWLEDGE_EN);
    expect(prompts[0]).not.toContain(PRODUCT_KNOWLEDGE_ZH);
    expect(toolTexts[0]).toContain('# English manual');

    faux.setResponses([
      (context) => {
        prompts.push(getCurrentSystemPrompt(context.messages));
        return readManual();
      },
      (context) => {
        toolTexts.push(lastToolText(context.messages));
        return fauxAssistantMessage('second done');
      },
    ]);
    await runNext(2, 'second');
    expect(prompts[1]).toContain(PRODUCT_KNOWLEDGE_ZH);
    expect(prompts[1]).not.toContain(PRODUCT_KNOWLEDGE_EN);
    expect(toolTexts[1]).toContain('# 中文手册');
  } finally {
    store.close();
  }
});
