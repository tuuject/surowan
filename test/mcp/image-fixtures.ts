import { join } from 'node:path';
import type { ToolResultMessage } from '@earendil-works/pi-ai';
import { afterEach } from 'vitest';
import { awaitServerAttempts } from '../../src/capabilities/mcp/availability.ts';
import type { McpToolResult } from '../../src/capabilities/mcp/content.ts';
import { McpManager } from '../../src/capabilities/mcp/index.ts';
import { localImageAssets } from '../../src/capabilities/media/local-assets.ts';
import { encodeContextMessage } from '../../src/context/codec.ts';
import { ConversationContextStore } from '../../src/context/store/index.ts';
import { previewContext } from '../../src/platform/invocation-context.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { fixture } from '../admin/fixtures.ts';
import { seedAdminFixture } from '../fixtures/admin-seed.ts';
import { afterThisTest } from '../helpers.ts';

const closes: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0)) {
    await close();
  }
});

export async function imageFixture(payloadMaxBytes = 1_048_576) {
  const f = await fixture();
  const seed = seedAdminFixture(f.store);
  const config = {
    ...f.loaded.config,
    mcp: {
      servers: [
        {
          alias: 'local',
          transport: 'stdio' as const,
          command: [process.execPath, join(import.meta.dirname, '..', 'fixtures', 'mcp-server.ts')],
          tools: ['images', 'echo'],
          payload_max_bytes: payloadMaxBytes,
          result_max_bytes: 32_768,
          default_tool_policy: { read_only: true, timeout_seconds: 10 },
        },
      ],
    },
  };
  const manager = new McpManager(f.store, config, new SecretStore());
  afterThisTest(
    async () => {
      if (f.store.db.open) {
        await manager.stop();
        await f.server.stop();
        f.store.close();
      }
    },
    () => {
      closes.push(async () => {
        if (f.store.db.open) {
          await manager.stop();
          await f.server.stop();
          f.store.close();
        }
      });
    },
  );
  await manager.start();
  await awaitServerAttempts(manager);
  const contexts = new ConversationContextStore(f.store);
  // The seeded rows are panel display data that the codec cannot decode.
  contexts.rebuildForConversations([seed.conversationId]);
  const { header } = contexts.open(seed.conversationId, 'mcp-test');
  const context = {
    ...previewContext('telegram'),
    invocationId: seed.invocationA,
    conversationId: seed.conversationId,
    // The MCP binding is resolved from the published configuration, which lists
    // this Telegram chat; the seeded admin rows keep their own internal ids.
    hostChatId: BigInt(f.loaded.config.telegram.chats[0]?.id ?? 0),
    internalChatId: seed.chatId,
    header,
  };
  const tool = manager.createTools(context, Date.now() + 30_000, config).find((tool) => tool.name === 'local__images');
  if (tool === undefined) {
    throw new Error('Missing image tool');
  }
  const assets = localImageAssets(f.store.orm, f.loaded.config.data_dir);
  return { ...f, config, seed, manager, context, tool, contexts, assets };
}
export type ImageFixture = Awaited<ReturnType<typeof imageFixture>>;

export function appendImageResult(
  f: ImageFixture,
  result: McpToolResult,
  toolCallId = 'call_images',
): ToolResultMessage {
  const message: ToolResultMessage = {
    role: 'toolResult',
    toolCallId,
    toolName: 'local__images',
    content: result.content,
    details: { ...result.details },
    isError: result.isError === true,
    timestamp: Date.now(),
  };
  const encoded = encodeContextMessage(message);
  if (encoded === undefined) {
    throw new Error('Missing encoded result');
  }
  f.contexts.append(f.context.header, {
    invocationId: f.seed.invocationA,
    role: encoded.role,
    json: encoded.json,
    estTokens: 100,
    isCheckpoint: false,
  });
  return message;
}
