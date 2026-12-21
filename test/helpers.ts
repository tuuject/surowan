import { access, chmod, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type Api, createModels, type FauxProviderHandle, type Model, type Models } from '@earendil-works/pi-ai';
import { type ServerType, serve } from '@hono/node-server';
import { onTestFinished } from 'vitest';
import { BUNDLED_SYSTEM_RESOURCES_DIR, FileSystemResources } from '../src/adapters/local-monolith/system-resources.ts';
import {
  createTelegramHost,
  type TelegramHost,
  type TelegramTransport,
} from '../src/adapters/local-monolith/telegram/host.ts';
import type { AgentSectionConfig, FileConfig, RawConfig, ThinkingLevelConfig } from '../src/platform/config/index.ts';
import {
  type ConversationScope,
  type ImConversationRef,
  identityConversation,
  toChatId,
  toConversationId,
} from '../src/platform/im-host/identity.ts';
import type { ImSendRatePolicy } from '../src/platform/im-host/policy.ts';
import type {
  CapabilityRefResolver,
  DirectImage,
  InvocationContext,
  VisibleSender,
} from '../src/platform/invocation-context.ts';
import { noMemoReads } from '../src/platform/invocation-context.ts';
import { keychainPath } from '../src/platform/keychain.ts';
import type { PromptTemplateModel } from '../src/platform/prompt/template.ts';
import { buildModelRegistry } from '../src/platform/providers.ts';
import { RuntimeConfigurationStore } from '../src/platform/runtime-config.ts';
import { SecretStore } from '../src/platform/secrets.ts';
import type { SystemResources } from '../src/platform/system-resources.ts';
import { BUILTIN_PLUGINS } from '../src/plugins/builtin.ts';
import { loadPlugins } from '../src/plugins/plugin.ts';

export type { TelegramHost, TelegramTransport };

import { eq } from 'drizzle-orm';
import type { SqliteStore } from '../src/adapters/local-monolith/database.ts';
import { ContextBuilder, type Injection } from '../src/context/builder/index.ts';
import type { ContextInjector } from '../src/context/injector.ts';
import { ContextRefStore, createCapabilityResolver } from '../src/context/refs.ts';
import { ConversationContextStore } from '../src/context/store/index.ts';
import type { ContextHeader } from '../src/context/store/types.ts';
import type { AgentRuntimeOptions } from '../src/orchestration/agent-runtime/types.ts';
import { KEY_JAR_FILE } from '../src/platform/config/validate.ts';
import { invocations } from '../src/store/schema/index.ts';

/**
 * Reference resolver bound to one Conversation Context, exactly as the runtime
 * builds it. Tests use it to authorize `img_` / `stk_` / reply refs without
 * hand-rolling a resolver per file.
 */
export function invocationCapabilities(
  store: SqliteStore,
  config: RawConfig,
  header: ContextHeader,
): CapabilityRefResolver {
  const refs = new ContextRefStore(store, { ttlHours: () => config.agent!.context!.ref_ttl_hours });
  return createCapabilityResolver(refs, header);
}

/** Loads the real system:/// resource tree, plugin skills included, for integration-style tests. */
export function bundledSystemResources(): Promise<SystemResources> {
  return FileSystemResources.load(BUNDLED_SYSTEM_RESOURCES_DIR, loadPlugins(BUILTIN_PLUGINS).skillDirectories);
}

export interface TestContextOptions {
  readonly contextWindow?: number;
  readonly toolDefinitionCharacters?: number;
  readonly maxOutputTokens?: number;
  readonly supportsImages?: boolean;
  readonly agentModel?: PromptTemplateModel;
  readonly sleepy?: boolean;
  /** Render the batch of another bucket attached to the same invocation. */
  readonly bucketId?: bigint;
  /** Telegram message IDs the retained transcript already carries. */
  readonly injectedMessageIds?: ReadonlySet<string>;
  /** The sticker catalog the retained transcript already carries. */
  readonly carriedStickerCatalog?: string | null;
  /** Context injectors to render this batch with. */
  readonly injectors?: readonly ContextInjector[];
  /** Per-injector signatures the retained transcript already carries. */
  readonly carriedInjections?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly skills?: SystemResources;
}

export interface TestInvocationContext extends InvocationContext {
  readonly conversationId: bigint;
  readonly header: ContextHeader;
  readonly imageCapabilities: ReadonlyMap<string, bigint>;
  readonly replyTargets: ReadonlyMap<string, { readonly conversationId: bigint; readonly threadId: bigint }>;
  readonly directImages: readonly DirectImage[];
  readonly visibleSenders: ReadonlyMap<string, VisibleSender>;
  readonly callerUserId: bigint | null;
  readonly omittedNewMessages: number;
  /** One contribution per context injector, in run order. */
  readonly injections: Injection['injections'];
}

/**
 * Assembles the two halves of a run's prompt the way the runtime does — the
 * stable system prompt and one injected batch — for tests that assert on
 * rendered context instead of driving a full invocation.
 */
export function renderInvocationContext(
  store: SqliteStore,
  config: RawConfig,
  invocationId: bigint,
  options: TestContextOptions = {},
): TestInvocationContext {
  const refs = new ContextRefStore(store, { ttlHours: () => config.agent!.context!.ref_ttl_hours });
  const builder = new ContextBuilder(store, refs, options.skills?.skills ?? [], options.injectors ?? []);
  const identity = builder.identity(config, invocationId);
  const supportsImages = options.supportsImages ?? false;
  const stable = builder.buildSystemPrompt(
    config,
    identity,
    supportsImages,
    options.agentModel ?? {
      provider: config.agent!.provider ?? 'unconfigured',
      model: config.agent!.model ?? 'unconfigured',
    },
  );
  const contexts = new ConversationContextStore(store);
  const { header } = contexts.open(identity.conversationId, stable.systemPromptHash);
  const bucketId =
    options.bucketId ??
    store.orm.select({ bucketId: invocations.bucketId }).from(invocations).where(eq(invocations.id, invocationId)).get()
      ?.bucketId;
  if (bucketId === undefined) {
    throw new Error(`Invocation ${invocationId} has no bucket`);
  }
  const injection = builder.renderInjection(config, {
    header,
    identity,
    bucketId,
    seq: header.nextSeq,
    injectedMessageIds: options.injectedMessageIds ?? new Set<string>(),
    sleepy: options.sleepy ?? false,
    supportsImages,
    contextWindow: options.contextWindow ?? 200_000,
    toolDefinitionCharacters: options.toolDefinitionCharacters ?? 0,
    maxOutputTokens: options.maxOutputTokens ?? 32_768,
    transcriptCharacters: 0,
    carriedStickerCatalog: options.carriedStickerCatalog ?? null,
    carriedInjections: options.carriedInjections ?? new Map<string, ReadonlySet<string>>(),
    agentModel: options.agentModel ?? {
      provider: config.agent!.provider ?? 'unconfigured',
      model: config.agent!.model ?? 'unconfigured',
    },
  });
  const replyTargets = new Map(
    [...refsReplyTargets(store, header)].map(
      (entry) => [entry.messageId, { conversationId: entry.conversationId, threadId: entry.threadId }] as const,
    ),
  );
  return {
    invocationId,
    hostKind: identity.hostKind,
    language: identity.language,
    hostChatId: identity.hostChatId,
    internalChatId: identity.internalChatId,
    threadId: identity.threadId,
    completion: identity.completion,
    systemPrompt: stable.systemPrompt,
    userPrompt: injection.text,
    conversationId: identity.conversationId,
    header,
    imageCapabilities: injection.mediaRefs,
    replyTargets,
    directImages: injection.directImages,
    visibleSenders: new Map(injection.visibleSenders.map((sender) => [sender.userId.toString(), sender])),
    callerUserId: injection.callerUserId,
    omittedNewMessages: injection.omittedNewMessages,
    memoReads: noMemoReads,
    injections: injection.injections,
  };
}

function refsReplyTargets(
  store: SqliteStore,
  header: ContextHeader,
): { messageId: string; conversationId: bigint; threadId: bigint }[] {
  return store.db
    .prepare<[bigint], { ref: string; target_conversation_id: bigint; target_thread_id: bigint }>(
      "SELECT ref, target_conversation_id, target_thread_id FROM context_refs WHERE context_id = ? AND kind = 'reply'",
    )
    .all(header.id)
    .map((row) => ({
      messageId: row.ref.slice('reply:'.length),
      conversationId: row.target_conversation_id,
      threadId: row.target_thread_id,
    }));
}

/**
 * The fixture always writes a fully configured `agent` section and a `telegram`
 * section, so transforms may treat their fields as present; `FileConfig` itself
 * keeps them optional.
 */
export type FixtureConfig = Omit<FileConfig, 'agent' | 'telegram'> & {
  telegram: NonNullable<FileConfig['telegram']>;
  agent: Omit<
    AgentSectionConfig,
    | 'provider'
    | 'model'
    | 'thinking_level'
    | 'system_prompt_file'
    | 'max_concurrency'
    | 'context_stop_ratio'
    | 'history_messages'
    | 'daily_budget'
    | 'context'
    | 'rate_limits'
  > & {
    provider: string;
    model: string;
    thinking_level: ThinkingLevelConfig;
    system_prompt_file: string;
    max_concurrency: number;
    context_stop_ratio: number;
    history_messages: number;
    daily_budget: { max_tokens: number };
    context: Required<NonNullable<AgentSectionConfig['context']>>;
    rate_limits: Required<NonNullable<AgentSectionConfig['rate_limits']>>;
  };
};

export function testConfigJsonc(directory: string, transform?: (config: FixtureConfig) => void): string {
  const path = (name: string) => join(directory, name).replaceAll('\\', '/');
  const config: FixtureConfig = {
    version: 1,
    data_dir: path('data'),
    timezone: 'UTC',
    telegram: {
      token: { jar: 'telegram' },
      process_bot_messages: false,
      bucket_window_seconds: 15,
      chats: [
        {
          id: 123456789,
          instructions_file: 'chat-instructions.md',
        },
      ],
    },
    providers: {
      agent: {
        kind: 'custom',
        base_url: 'https://example.test/v1',
        api: 'openai-responses',
        api_key: { jar: 'agent' },
        models: [
          {
            id: 'agent-model',
            name: 'Agent Model',
            reasoning: true,
            compat: { supports_developer_role: false },
            input: ['text', 'image'],
            context_window: 200000,
            max_tokens: 32768,
            cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 },
          },
        ],
      },
      vision: {
        kind: 'custom',
        base_url: 'https://example.test/v1',
        api: 'openai-responses',
        api_key: { jar: 'vision' },
        models: [
          {
            id: 'vision-model',
            name: 'Vision Model',
            reasoning: false,
            input: ['text', 'image'],
            context_window: 128000,
            max_tokens: 8192,
            cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 1 },
          },
        ],
      },
    },
    agent: {
      provider: 'agent',
      model: 'agent-model',
      daily_budget: { max_tokens: 300000 },
      thinking_level: 'low',
      system_prompt_file: 'agent-system-prompt.md',
      max_concurrency: 4,
      context_stop_ratio: 0.8,
      history_messages: 20,
      send_nudge_enabled: true,
      context: {
        retained_sends_target: 2,
        retained_sends_max: 3,
        hard_token_ratio: 0.6,
        ref_ttl_hours: 72,
        idle_grace_seconds: 0,
        max_wall_clock_seconds: 900,
        agent_cache_size: 8,
      },
      rate_limits: {
        sends_per_window: 6,
        window_seconds: 300,
        turns_per_injection: 8,
      },
    },
    vision: {
      provider: 'vision',
      model: 'vision-model',
      max_output_tokens: 2048,
      max_concurrency: 2,
      prompt_version: 1,
      daily_budget: {
        max_tokens: 200000,
        max_images: 200,
      },
    },
    retention: {
      online_days: 30,
      backup_copies: 7,
    },
    admin: {
      host: '127.0.0.1',
      port: 8899,
      session_ttl_hours: 12,
    },
    paths: {
      database: path('surowan.sqlite'),
      media_cache: path('media'),
      backups: path('backups'),
    },
  };
  transform?.(config);
  return `${JSON.stringify(config, null, 2)}\n`;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The registry half of a configuration snapshot, as a test builds it. */
export interface TestRegistry {
  readonly models: Models;
  readonly visionModel: Model<Api> | undefined;
}

/** A registry whose only provider is the faux one: nothing here reaches a network. */
export function fauxRegistry(faux: FauxProviderHandle): TestRegistry {
  const models = createModels();
  models.setProvider(faux.provider);
  return { models, visionModel: faux.getModel() };
}

/**
 * The configuration store tests run against. Without a registry it is built from
 * the configuration exactly as `serve` builds it at startup; a test that drives
 * the model with a faux provider passes `fauxRegistry(faux)` so the snapshot
 * carries it.
 */
export async function testConfigStore(
  initial: { readonly config: RawConfig; readonly hash: string; readonly configPath: string },
  registry?: TestRegistry,
): Promise<RuntimeConfigurationStore> {
  const resolved =
    registry ?? (await buildModelRegistry(initial.config, null, new SecretStore(keychainPath(initial.configPath))));
  return new RuntimeConfigurationStore({ ...initial, ...resolved });
}

export async function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** Local loopback fixture server; port 0 lets the OS pick a free port. */
export async function startFixtureServer(
  fetch: (request: Request) => Response | Promise<Response>,
): Promise<{ server: ServerType; port: number }> {
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch });
  // @hono/node-server binds asynchronously, so wait for the listening event.
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    await stopFixtureServer(server);
    throw new Error('Fixture server did not report a listening address');
  }
  return { server, port: address.port };
}

export async function stopFixtureServer(server: ServerType): Promise<void> {
  if ('closeAllConnections' in server) {
    server.closeAllConnections();
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export async function writeTestConfig(
  directory: string,
  configPath: string,
  jsonc: string = testConfigJsonc(directory),
  systemPrompt = 'Participate safely.',
  chatInstructions = 'private',
): Promise<void> {
  await writeFile(join(directory, 'agent-system-prompt.md'), systemPrompt);
  await writeFile(join(directory, 'chat-instructions.md'), chatInstructions);
  await writeFile(configPath, jsonc);
  await writeTestKeychain(dirname(configPath));
  if (process.platform !== 'win32') {
    // Reload and the config writer demand mode 0600, like `serve` does. Tests
    // that exercise the permission check change this themselves.
    await chmod(configPath, 0o600);
  }
}

/** The entries `testConfigJsonc` references; a test adds its own through `entries`. */
export const TEST_KEYCHAIN = {
  telegram: 'telegram-secret',
  agent: 'agent-secret',
  vision: 'vision-secret',
} as const satisfies Readonly<Record<string, string>>;

/** Writes `key.json` in the keychain format, with the mode the file demands. */
export async function writeTestKeychain(
  directory: string,
  entries: Readonly<Record<string, string>> = {},
  options: { readonly replace?: boolean; readonly createdAt?: string } = {},
): Promise<void> {
  const path = join(directory, KEY_JAR_FILE);
  // `replace` writes exactly `entries`: the docs screenshot fixture names its
  // own entries and cannot inherit the shared ones it would then show as unused.
  const sources = options.replace === true ? entries : { ...TEST_KEYCHAIN, ...entries };
  const created = options.createdAt ?? new Date(0).toISOString();
  const keychain = {
    version: 1,
    entries: Object.fromEntries(Object.entries(sources).map(([name, value]) => [name, { value, created_at: created }])),
  };
  await writeFile(path, `${JSON.stringify(keychain, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

/**
 * A real Telegram host over a fake transport.
 *
 * The platform must not know what Telegram looks like, so tests that used to
 * stub a `TelegramSendApi` now stub the transport underneath a real host. They
 * keep asserting on the exact wire calls, which is the point: the extraction
 * moved code, not behaviour.
 */
export function testTelegramHost(
  transport: TelegramTransport,
  options: { readonly sendRate?: ImSendRatePolicy; readonly now?: () => number } = {},
): TelegramHost {
  return createTelegramHost({
    transport,
    sendRate: () => options.sendRate ?? { sendsPerWindow: 6, windowSeconds: 300 },
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

/**
 * The host plus the conversation resolver the runtime now asks for, as a
 * spreadable pair for `AgentRuntimeOptions`.
 */
export function testTelegramRuntime(
  transport: TelegramTransport,
  options: {
    readonly scope?: ConversationScope;
    readonly sendRate?: ImSendRatePolicy;
    readonly now?: () => number;
  } = {},
): { readonly hosts: AgentRuntimeOptions['hosts']; readonly conversation: AgentRuntimeOptions['conversation'] } {
  const scope = options.scope ?? 'private';
  return {
    hosts: { telegram: testTelegramHost(transport, options) },
    // Mirrors resolveConversation: a synthetic target (no native id) gets the
    // explicit non-delivery '0' ref, never the internal id on the wire.
    conversation: (target) =>
      target.hostChatId === null
        ? {
            host: 'telegram',
            id: toConversationId(target.conversationId),
            chatId: toChatId('0'),
            topicId: target.threadId === 0n ? null : target.threadId,
            scope,
          }
        : identityConversation(target, 'telegram', scope),
  };
}

/**
 * Runs `close` when the current test finishes. Shared fixture modules use this
 * instead of module-level afterEach/afterAll: with `isolate: false` those
 * hooks bind only to the file that evaluated the fixture module first, so
 * teardown has to attach to the test that opened the resource. Calls made
 * outside a test (a beforeAll, say) run `fallback` — usually pushing onto the
 * module's own cleanup array.
 */
export function afterThisTest(close: () => Promise<void> | void, fallback: () => void): void {
  try {
    onTestFinished(close);
  } catch {
    fallback();
  }
}

/** Removes `directory` when the current test finishes; outside a test it lands in `bag`. */
export function trackTempDirectory(bag: string[], directory: string): void {
  afterThisTest(
    () => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    () => {
      bag.push(directory);
    },
  );
}

/** The host plus the conversation ref the send tool environment now asks for. */
export function testSendToolEnv(
  transport: TelegramTransport,
  context: {
    readonly hostChatId: bigint | null;
    readonly internalChatId: bigint;
    readonly threadId: bigint;
    readonly conversationId: bigint;
  },
  options: {
    readonly scope?: ConversationScope;
    readonly sendRate?: ImSendRatePolicy;
    readonly now?: () => number;
  } = {},
): { readonly host: TelegramHost; readonly conversation: ImConversationRef } {
  const scope = options.scope ?? 'private';
  return {
    host: testTelegramHost(transport, options),
    conversation: identityConversation(context, 'telegram', scope),
  };
}
