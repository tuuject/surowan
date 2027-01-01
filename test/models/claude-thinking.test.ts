import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssistantMessage, Message, Models, ThinkingLevel } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, test } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import { buildModelRegistry } from '../../src/platform/providers.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { type FixtureConfig, testConfigJsonc, writeTestConfig, writeTestKeychain } from '../helpers.ts';

type ThinkingLevels = NonNullable<FixtureConfig['providers'][string]['models'][number]['thinking_levels']>;

interface SentRequest {
  readonly url: string;
  readonly betas: readonly string[];
  readonly body: {
    readonly max_tokens: number;
    readonly thinking?: Record<string, unknown>;
    readonly output_config?: Record<string, unknown>;
    readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  };
}

const ADAPTIVE = {
  type: 'adaptive',
  display: 'summarized',
  block_binding: { prefix_mismatch_behavior: 'drop_block' },
};
const BINDING_BETA = 'thinking-binding-controls-2026-08-01';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function claudeModel(id: string, extra: { reasoning?: boolean; thinking_levels?: ThinkingLevels } = {}) {
  return {
    id,
    name: id,
    reasoning: true,
    input: ['text' as const],
    context_window: 200_000,
    max_tokens: 64_000,
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    ...extra,
  };
}

async function registry(provider: FixtureConfig['providers'][string]): Promise<Models> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-claude-thinking-'));
  directories.push(directory);
  const configPath = join(directory, 'config.jsonc');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, (draft) => {
      draft.providers.claude = provider;
    }),
  );
  await writeTestKeychain(directory, { builtin: 'builtin-secret', custom: 'custom-secret' });
  const loaded = await loadConfig(configPath);
  return (await buildModelRegistry(loaded.config, null, new SecretStore(keychainPath(loaded.configPath)))).models;
}

function anthropic(...models: ReturnType<typeof claudeModel>[]): Promise<Models> {
  return registry({ kind: 'builtin', provider: 'anthropic', api_key: { jar: 'builtin' }, models });
}

/** Sends one request through the registry and returns what would have gone over the wire. */
async function send(
  models: Models,
  id: string,
  options: { reasoning?: ThinkingLevel; maxTokens?: number; onPayload?: (payload: unknown) => unknown } = {},
  messages: Message[] = [{ role: 'user', content: 'hello', timestamp: 0 }],
): Promise<SentRequest> {
  const model = models.getModel('claude', id);
  if (model === undefined) {
    throw new Error(`Expected ${id} to be registered`);
  }
  let sent: SentRequest | undefined;
  const response = await models.completeSimple(
    model,
    { messages },
    {
      ...options,
      maxRetries: 0,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        sent = {
          url: request.url,
          betas: (request.headers.get('anthropic-beta') ?? '').split(',').filter((beta) => beta.length > 0),
          body: (await request.json()) as SentRequest['body'],
        };
        return Response.json({ type: 'error', error: { type: 'api_error', message: 'captured' } }, { status: 400 });
      },
    },
  );
  if (sent === undefined) {
    throw new Error(`No request was sent: ${response.errorMessage}`);
  }
  return sent;
}

function thoughtfulReply(model: string, content: AssistantMessage['content']): AssistantMessage {
  return {
    role: 'assistant',
    api: 'anthropic-messages',
    provider: 'anthropic',
    model,
    content,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: 1,
  };
}

describe('Claude thinking on the Anthropic endpoint', () => {
  test.each(['claude-opus-5-5', 'claude-opus-5-6', 'claude-haiku-5-5', 'claude-opus-4-6', 'claude-nova-7'])(
    'sends %s the configured level as an effort',
    async (id) => {
      const models = await anthropic(claudeModel(id, { thinking_levels: ['low', 'high', 'max'] }));
      for (const level of ['low', 'high', 'max'] as const) {
        const { body, betas, url } = await send(models, id, { reasoning: level });
        expect(new URL(url).hostname).toBe('api.anthropic.com');
        expect(body.thinking).toEqual(ADAPTIVE);
        expect(body.output_config).toEqual({ effort: level });
        expect(betas).toContain(BINDING_BETA);
      }
    },
  );

  test.each(['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-4-5-20251101', 'claude-sonnet-4-20250514'])(
    'keeps the token budget for %s',
    async (id) => {
      const { body, betas } = await send(await anthropic(claudeModel(id)), id, { reasoning: 'high' });
      expect(body.thinking).toMatchObject({ type: 'enabled', budget_tokens: 16_384 });
      expect(body.output_config).toBeUndefined();
      expect(betas).not.toContain(BINDING_BETA);
    },
  );

  test.each([
    { id: 'claude-haiku-5-5', thinking: { type: 'disabled' }, effort: undefined },
    { id: 'claude-opus-5', thinking: { type: 'disabled' }, effort: undefined },
    { id: 'claude-opus-5-5', thinking: ADAPTIVE, effort: { effort: 'low' } },
    { id: 'claude-sonnet-5-6', thinking: ADAPTIVE, effort: { effort: 'low' } },
  ])('turns thinking off for $id, or down to low where it cannot stop', async ({ id, thinking, effort }) => {
    // `off` left out of the declared levels, and a model declared as
    // non-reasoning, must both reach the same request.
    for (const extra of [{}, { thinking_levels: ['low', 'high'] as ThinkingLevels }, { reasoning: false }]) {
      const { body } = await send(await anthropic(claudeModel(id, extra)), id);
      expect(body.thinking).toEqual(thinking);
      expect(body.output_config).toEqual(effort);
    }
  });

  test('gives thinking its own room above the caller’s answer cap', async () => {
    const models = await anthropic(claudeModel('claude-opus-5-5'), claudeModel('claude-haiku-5-5'));
    expect((await send(models, 'claude-opus-5-5', { reasoning: 'high', maxTokens: 1_024 })).body.max_tokens).toBe(
      17_408,
    );
    expect((await send(models, 'claude-opus-5-5', { reasoning: 'high', maxTokens: 64_000 })).body.max_tokens).toBe(
      64_000,
    );
    expect((await send(models, 'claude-haiku-5-5', { maxTokens: 1_024 })).body.max_tokens).toBe(1_024);
  });

  test('replays thinking while it is on and leaves it out while it is off', async () => {
    const id = 'claude-haiku-5-5';
    const thinking = { type: 'thinking' as const, thinking: 'private', thinkingSignature: 'signed' };
    const history: Message[] = [
      { role: 'user', content: 'first', timestamp: 0 },
      thoughtfulReply(id, [thinking, { type: 'text', text: 'answer' }]),
      { role: 'user', content: 'second', timestamp: 2 },
      thoughtfulReply(id, [thinking]),
      { role: 'user', content: 'third', timestamp: 4 },
    ];
    const models = await anthropic(claudeModel(id));
    const replayed = JSON.stringify((await send(models, id, { reasoning: 'low' }, history)).body.messages);
    expect(replayed.match(/"signature":"signed"/g)).toHaveLength(2);

    const { messages } = (await send(models, id, {}, history)).body;
    expect(JSON.stringify(messages)).not.toContain('signed');
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'user']);
  });

  test('shows a payload observer the request that is sent', async () => {
    const models = await anthropic(claudeModel('claude-opus-5-5'));
    let observed: unknown;
    const { body } = await send(models, 'claude-opus-5-5', {
      reasoning: 'medium',
      onPayload: (payload) => {
        observed = payload;
        return undefined;
      },
    });
    expect(observed).toMatchObject({ thinking: body.thinking, output_config: { effort: 'medium' } });
  });

  test('covers a custom provider on the same endpoint and leaves gateways alone', async () => {
    const custom = (base_url: string) =>
      registry({
        kind: 'custom',
        base_url,
        api: 'anthropic-messages',
        api_key: { jar: 'custom' },
        models: [claudeModel('claude-opus-5-5')],
      });
    const direct = await send(await custom('https://api.anthropic.com/v1'), 'claude-opus-5-5', { reasoning: 'low' });
    expect(direct.url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/);
    expect(direct.body.thinking).toEqual(ADAPTIVE);

    const gateway = await send(await custom('https://gateway.example/v1'), 'claude-opus-5-5', { reasoning: 'low' });
    expect(gateway.body.thinking).toMatchObject({ type: 'enabled' });
    const openrouter = await registry({
      kind: 'builtin',
      provider: 'openrouter',
      api_key: { jar: 'builtin' },
      models: [claudeModel('anthropic/claude-opus-5.5')],
    });
    const routed = await send(openrouter, 'anthropic/claude-opus-5.5', { reasoning: 'low' });
    expect(routed.body.thinking).toMatchObject({ type: 'enabled' });
  });
});
