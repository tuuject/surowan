import { afterAll, describe, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createModels,
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentSystemPrompt,
} from '@earendil-works/pi-ai';
import type { Update } from 'grammy/types';
import { AgentRuntime } from '../../src/orchestration/agent-runtime/index.ts';
import { ConversationRuntime } from '../../src/orchestration/conversation-runtime.ts';
import { BucketScheduler } from '../../src/orchestration/scheduler/index.ts';
import type { TelegramTransport } from '../../src/adapters/local-monolith/telegram/host.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { previewContext } from '../../src/platform/invocation-context.ts';
import { buildModelRegistry } from '../../src/platform/providers.ts';
import { RuntimeConfigurationStore, type InvocationConfigSnapshot } from '../../src/platform/runtime-config.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { emptySystemResources } from '../../src/platform/system-resources.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { TelegramIngestion } from '../../src/ingress/telegram-ingestion/index.ts';
import {
  type FixtureConfig,
  sleep,
  testConfigJsonc,
  testTelegramRuntime,
  type TestRegistry,
  writeTestConfig,
} from '../helpers.ts';

const directories: string[] = [];
const CHAT_ID = 123456789;

afterAll(async () => {
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })),
  );
});

function textUpdate(updateId: number, messageId: number, text: string): Update {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: 1_700_000_000 + messageId,
      chat: { id: CHAT_ID, type: 'private', first_name: 'Owner' },
      from: { id: 42, is_bot: false, first_name: 'Alice' },
      text,
    },
  };
}

function fauxAgent(): ReturnType<typeof fauxProvider> {
  return fauxProvider({
    provider: 'agent',
    models: [{ id: 'agent-model', input: ['text'], contextWindow: 200_000, maxTokens: 32_768, reasoning: true }],
  });
}

interface Fixture {
  readonly store: SqliteStore;
  readonly config: RawConfig;
  readonly configStore: RuntimeConfigurationStore;
  /** The registry the fixture's own store was built with. */
  readonly registry: TestRegistry;
  readonly ingestion: TelegramIngestion;
  readonly scheduler: BucketScheduler;
  readonly sends: string[];
  runtimeWith(
    faux: ReturnType<typeof fauxProvider>,
    config?: RawConfig,
  ): {
    readonly runtime: AgentRuntime;
    readonly registry: TestRegistry;
    readonly runtimeStore: RuntimeConfigurationStore;
  };
}

async function setup(): Promise<Fixture> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-config-snapshot-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  const jsonc = testConfigJsonc(directory, (config: FixtureConfig) => {
    // Zero-second windows let a test open each invocation by hand; the nudge
    // would otherwise inject turns that are irrelevant to these assertions.
    config.telegram.bucket_window_seconds = 0;
    config.agent!.send_nudge_enabled = false;
    config.agent!.context!.idle_grace_seconds = 0;
  });
  await writeTestConfig(directory, configPath, jsonc);
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  const registry = await buildModelRegistry(loaded.config, null, new SecretStore(keychainPath(configPath)));
  const configStore = new RuntimeConfigurationStore({ config: loaded.config, hash: loaded.hash, ...registry });
  const sends: string[] = [];
  let messageId = 900;
  const sendApi: TelegramTransport = {
    sendMessage: async (_chatId, text) => {
      sends.push(text);
      return { message_id: ++messageId, date: 1_700_000_100, chat: { id: CHAT_ID } };
    },
    sendSticker: async () => ({ message_id: ++messageId, date: 1_700_000_100, chat: { id: CHAT_ID } }),
  };
  const conversationRuntime = new ConversationRuntime({
    agentCacheSize: () => loaded.config.agent!.context!.agent_cache_size,
  });
  return {
    store,
    config: loaded.config,
    configStore,
    registry,
    ingestion: new TelegramIngestion(store, configStore, { id: 999 }),
    scheduler: new BucketScheduler(store, configStore, async () => ({ state: 'completed', reason: 'done' })),
    sends,
    runtimeWith: (faux, config = loaded.config) => {
      const models = createModels();
      models.setProvider(faux.provider);
      const fauxModels: TestRegistry = { models, visionModel: faux.getModel() };
      const runtimeStore = new RuntimeConfigurationStore({ config, hash: 'runtime', ...fauxModels });
      return {
        runtime: new AgentRuntime({
          store,
          configStore: runtimeStore,
          secrets: new SecretStore(),
          ...testTelegramRuntime(sendApi),
          bot: { id: 999n, displayName: 'Surowan', username: 'surowan' },
          systemResources: emptySystemResources(),
          conversationRuntime,
        }),
        registry: fauxModels,
        runtimeStore,
      };
    },
  };
}

/** A snapshot carrying `registry`, as the scheduler hands one to a run. */
function snapshotOf(config: RawConfig, registry: TestRegistry, hash = 'snapshot'): InvocationConfigSnapshot {
  return new RuntimeConfigurationStore({ config, hash, ...registry }).beginInvocation();
}

function withAgent(
  base: RawConfig,
  patch: {
    readonly systemPrompt?: string;
    readonly thinkingLevel?: RawConfig['agent']['thinking_level'];
    readonly sendMaxTextLength?: number;
  },
): RawConfig {
  return {
    ...base,
    agent: {
      ...base.agent,
      ...(patch.systemPrompt === undefined ? {} : { system_prompt: patch.systemPrompt }),
      ...(patch.thinkingLevel === undefined ? {} : { thinking_level: patch.thinkingLevel }),
      ...(patch.sendMaxTextLength === undefined ? {} : { send_max_text_length: patch.sendMaxTextLength }),
    },
  };
}

/** Ingests one message, opens its invocation and runs it under `snapshot`. */
async function runOnce(
  fixture: Fixture,
  runtime: AgentRuntime,
  snapshot: InvocationConfigSnapshot,
  updateId: number,
  messageId: number,
  text: string,
): Promise<bigint> {
  fixture.ingestion.ingest(textUpdate(updateId, messageId, text), new Date());
  const [invocationId] = fixture.scheduler.processDue(new Date());
  if (invocationId === undefined) {
    throw new Error('Expected a due invocation');
  }
  const outcome = await runtime.run(invocationId, snapshot, new AbortController().signal);
  expect(outcome).toEqual({ state: 'completed', reason: 'completed' });
  fixture.store.db.prepare("UPDATE invocations SET state = 'completed' WHERE id = ?").run(invocationId);
  fixture.store.db
    .prepare("UPDATE buckets SET state = 'completed' WHERE id = (SELECT bucket_id FROM invocations WHERE id = ?)")
    .run(invocationId);
  return invocationId;
}

function contextRows(
  store: SqliteStore,
): { readonly seq: bigint; readonly role: string; readonly payload_json: string }[] {
  return store.db
    .prepare<[], { seq: bigint; role: string; payload_json: string }>(
      'SELECT seq, role, payload_json FROM context_messages ORDER BY seq',
    )
    .all();
}

/** Assistant turns are never re-rendered from history, so they mark one run's context. */
function assistantTranscript(rows: readonly { readonly role: string; readonly payload_json: string }[]): string {
  return rows
    .filter((row) => row.role === 'assistant')
    .map((row) => row.payload_json)
    .join('\n');
}

function contextHash(store: SqliteStore): string | undefined {
  return store.db
    .prepare<[], { system_prompt_hash: string }>('SELECT system_prompt_hash FROM conversation_contexts')
    .get()?.system_prompt_hash;
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await sleep(10);
  }
  throw new Error('Timed out waiting for condition');
}

describe('configuration snapshots', () => {
  test('a reused cached agent is re-bound to the snapshot thinking level', async () => {
    const fixture = await setup();
    const faux = fauxAgent();
    const levels: (string | undefined)[] = [];
    faux.setResponses([
      (_context, options) => {
        levels.push(options?.reasoning);
        return fauxAssistantMessage('first answer');
      },
    ]);
    const { runtime, registry } = fixture.runtimeWith(faux);
    try {
      await runOnce(
        fixture,
        runtime,
        snapshotOf(withAgent(fixture.config, { thinkingLevel: 'low' }), registry),
        1,
        10,
        'first',
      );
      faux.setResponses([
        (_context, options) => {
          levels.push(options?.reasoning);
          return fauxAssistantMessage('second answer');
        },
      ]);
      // Only the thinking level differs: the cached agent must still take it.
      await runOnce(
        fixture,
        runtime,
        snapshotOf(withAgent(fixture.config, { thinkingLevel: 'high' }), registry, 'second'),
        2,
        11,
        'second',
      );
      expect(levels).toEqual(['low', 'high']);
    } finally {
      fixture.store.close();
    }
  }, 30_000);

  test('each run applies the send limit of its own snapshot', async () => {
    const fixture = await setup();
    const faux = fauxAgent();
    const text = 'x'.repeat(20);
    const sendCall = (): ReturnType<typeof fauxAssistantMessage> =>
      fauxAssistantMessage(fauxToolCall('send', { kind: 'text', text }), { stopReason: 'toolUse' });
    faux.setResponses([sendCall, () => fauxAssistantMessage('done')]);
    const { runtime, registry } = fixture.runtimeWith(faux);
    try {
      const first = await runOnce(
        fixture,
        runtime,
        snapshotOf(withAgent(fixture.config, { sendMaxTextLength: 10 }), registry),
        1,
        10,
        'first',
      );
      expect(
        fixture.store.db
          .prepare<[bigint], { error_code: string | null }>(
            "SELECT error_code FROM tool_calls WHERE invocation_id = ? AND tool_name = 'send'",
          )
          .all(first)
          .map((row) => row.error_code),
      ).toEqual(['send_text_too_long']);
      expect(
        fixture.store.db.prepare<[], { count: bigint }>('SELECT COUNT(*) AS count FROM host_sends').get()?.count,
      ).toBe(0n);

      faux.setResponses([sendCall, () => fauxAssistantMessage('done')]);
      const second = await runOnce(
        fixture,
        runtime,
        snapshotOf(withAgent(fixture.config, { sendMaxTextLength: 100 }), registry, 'second'),
        2,
        11,
        'second',
      );
      expect(
        fixture.store.db
          .prepare<[bigint], { state: string }>(
            "SELECT state FROM tool_calls WHERE invocation_id = ? AND tool_name = 'send'",
          )
          .all(second)
          .map((row) => row.state),
      ).toEqual(['success']);
      expect(fixture.sends).toEqual([text]);
    } finally {
      fixture.store.close();
    }
  }, 30_000);

  test('a reloaded reference TTL reaches the references issued after the publish', async () => {
    const fixture = await setup();
    const faux = fauxAgent();
    faux.setResponses([() => fauxAssistantMessage('first answer')]);
    const { runtime, registry, runtimeStore } = fixture.runtimeWith(faux);
    const refTtlHours = (): Record<string, number> =>
      Object.fromEntries(
        fixture.store.db
          .prepare<[], { ref: string; hours: number }>(
            "SELECT ref, ROUND((julianday(expires_at) - julianday(created_at)) * 24) AS hours FROM context_refs WHERE kind = 'reply'",
          )
          .all()
          .map((row) => [row.ref, row.hours]),
      );
    try {
      await runOnce(fixture, runtime, runtimeStore.beginInvocation(), 1, 10, 'first');
      expect(refTtlHours()).toEqual({ 'reply:10': fixture.config.agent!.context!.ref_ttl_hours });
      const config = {
        ...fixture.config,
        agent: { ...fixture.config.agent, context: { ...fixture.config.agent!.context, ref_ttl_hours: 1 } },
      };
      runtimeStore.publish({ config, hash: 'reloaded', ...registry });
      faux.setResponses([() => fauxAssistantMessage('second answer')]);
      await runOnce(fixture, runtime, runtimeStore.beginInvocation(), 2, 11, 'second');
      // The earlier reference keeps the expiry it was issued with.
      expect(refTtlHours()).toEqual({ 'reply:10': fixture.config.agent!.context!.ref_ttl_hours, 'reply:11': 1 });
    } finally {
      fixture.store.close();
    }
  }, 30_000);

  test('a snapshot with a different system prompt rebuilds the Conversation Context', async () => {
    const fixture = await setup();
    const faux = fauxAgent();
    faux.setResponses([() => fauxAssistantMessage('first answer')]);
    const { runtime, registry } = fixture.runtimeWith(faux);
    try {
      await runOnce(fixture, runtime, snapshotOf(fixture.config, registry), 1, 10, 'first');
      const before = contextRows(fixture.store);
      expect(before.length).toBeGreaterThan(0);
      expect(assistantTranscript(before)).toContain('first answer');
      const hashBefore = contextHash(fixture.store);

      faux.setResponses([() => fauxAssistantMessage('second answer')]);
      await runOnce(
        fixture,
        runtime,
        snapshotOf(
          withAgent(fixture.config, { systemPrompt: 'A completely different system prompt.' }),
          registry,
          'second',
        ),
        2,
        11,
        'second',
      );
      const after = contextRows(fixture.store);
      // The rebuild drops everything written under the old prompt and restarts
      // the sequence at 1, so the first run's assistant turn is gone while the
      // second run's own turn is there.
      expect(assistantTranscript(after)).not.toContain('first answer');
      expect(assistantTranscript(after)).toContain('second answer');
      expect(Math.min(...after.map((row) => Number(row.seq)))).toBe(1);
      expect(contextHash(fixture.store)).not.toBe(hashBefore);
    } finally {
      fixture.store.close();
    }
  }, 30_000);

  test('the agent sees prompt files without HTML comments, and a comment-only edit keeps the Context', async () => {
    const fixture = await setup();
    const faux = fauxAgent();
    const systemPrompts: string[] = [];
    const answer = (text: string) => (context: Parameters<FauxResponseFactory>[0]) => {
      systemPrompts.push(getCurrentSystemPrompt(context.messages));
      return fauxAssistantMessage(text);
    };
    const { runtime, registry } = fixture.runtimeWith(faux);
    try {
      const annotated = withAgent(fixture.config, {
        systemPrompt: '# Persona\n<!-- Why: {{ agent.api_key }} stays out of the prompt -->\nStay kind.',
      });
      faux.setResponses([answer('first answer')]);
      await runOnce(fixture, runtime, snapshotOf(annotated, registry, 'first'), 1, 10, 'first');
      expect(systemPrompts[0]).toContain('# Persona\nStay kind.');
      expect(systemPrompts[0]).not.toContain('<!--');
      expect(systemPrompts[0]).not.toContain('stays out of the prompt');
      const hashBefore = contextHash(fixture.store);

      // Only the note changes: the composed prompt is byte-identical, so the
      // canonical history written under it survives.
      const reworded = withAgent(fixture.config, {
        systemPrompt: '# Persona\n<!-- Why: a reworded operator note -->\nStay kind.',
      });
      faux.setResponses([answer('second answer')]);
      await runOnce(fixture, runtime, snapshotOf(reworded, registry, 'second'), 2, 11, 'second');
      expect(systemPrompts[1]).toBe(systemPrompts[0]);
      expect(contextHash(fixture.store)).toBe(hashBefore);
      const after = contextRows(fixture.store);
      expect(assistantTranscript(after)).toContain('first answer');
      expect(assistantTranscript(after)).toContain('second answer');
      expect(after.map((row) => row.payload_json).join('\n')).not.toContain('operator note');
    } finally {
      fixture.store.close();
    }
  }, 30_000);

  test('validateAdditionalTools validates against the model it is given', async () => {
    const fixture = await setup();
    const faux = fauxProvider({
      provider: 'agent',
      models: [
        { id: 'agent-model', input: ['text'], contextWindow: 200_000, maxTokens: 32_768 },
        { id: 'small-model', input: ['text'], contextWindow: 1_000, maxTokens: 512 },
      ],
    });
    const { runtime } = fixture.runtimeWith(faux);
    const large = faux.getModel('agent-model');
    const small = faux.getModel('small-model');
    if (large === undefined || small === undefined) {
      throw new Error('Expected both faux models to be registered');
    }
    try {
      expect(() => runtime.validateAdditionalTools(previewContext('telegram'), [], large)).not.toThrow();
      expect(() => runtime.validateAdditionalTools(previewContext('telegram'), [], small)).toThrow(
        /10% of the model context window/,
      );
    } finally {
      fixture.store.close();
    }
  }, 30_000);

  test('the scheduler hands the invocation the configuration current at queued to running', async () => {
    const fixture = await setup();
    const first = fixture.configStore.current();
    const second = snapshotOf(
      withAgent(fixture.config, { systemPrompt: 'A later published prompt.' }),
      fixture.registry,
      'second',
    );
    const seen: InvocationConfigSnapshot[] = [];
    // Phase 0 cannot publish a new configuration yet, so the store stands in for
    // the publication point.
    let published = first;
    fixture.configStore.current = () => published;
    fixture.configStore.beginInvocation = () => published;
    const scheduler = new BucketScheduler(fixture.store, fixture.configStore, async (_invocationId, snapshot) => {
      seen.push(snapshot);
      return { state: 'completed', reason: 'done' };
    });
    try {
      // The loop runs `processDue` and the launch in the same tick, so queue the
      // invocation by hand before the loop starts: it is created under `first`
      // and has to sit in `queued` while the publication happens.
      fixture.ingestion.ingest(textUpdate(1, 10, 'first'), new Date());
      const [invocationId] = scheduler.processDue(new Date());
      if (invocationId === undefined) {
        throw new Error('Expected a due invocation');
      }
      expect(
        fixture.store.db
          .prepare<[bigint], { state: string }>('SELECT state FROM invocations WHERE id = ?')
          .get(invocationId)?.state,
      ).toBe('queued');

      published = second;
      scheduler.start();
      await waitFor(() => seen.length === 1);
      // Neither the construction of the scheduler nor the queueing of the
      // invocation fixes its configuration; only the move to `running` does.
      expect(seen[0]).toBe(second);
      expect(seen[0]?.config.agent.system_prompt).toBe('A later published prompt.');
    } finally {
      await scheduler.stop();
      fixture.store.close();
    }
  }, 30_000);
});
