/**
 * Fixtures for the mouthpiece draft suites: a real `AdminServer` over a real
 * `SqliteStore`, with the global agent model served by the Faux provider so
 * every request the model "receives" can be read back.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AssistantMessage,
  type FauxProviderHandle,
  fauxAssistantMessage,
  fauxProvider,
  type Message,
  type SimpleStreamOptions,
  type Tool,
} from '@earendil-works/pi-ai';
import { expect } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import type { RuntimeConfigurationStore } from '../../src/platform/runtime-config.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import {
  type FixtureConfig,
  afterThisTest,
  fauxRegistry,
  testConfigJsonc,
  testConfigStore,
  writeTestConfig,
} from '../helpers.ts';

export const DRAFTS_PATH = '/api/mouthpiece/drafts';
const PASSWORD = 'correct-horse-battery';
/** A value the fixture's SecretStore knows, so redaction can be observed. */
export const FIXTURE_SECRET = 'mouthpiece-fixture-secret';

/**
 * The operator persona: an HTML comment that must never reach the model, and a
 * template variable that proves the text went through the agent's own render.
 */
export const PERSONA = [
  'You are Wan, a small plastic bowl who lives on a tablet.',
  '<!-- operator note: keep the bow joke, never show this line -->',
  'Call your operator "master". Local time zone: {{timezone}}.',
].join('\n');

/** What the Faux provider was handed for one completion. */
export interface SeenRequest {
  readonly systemPrompt: string;
  /** Everything but the `system` messages. */
  readonly messages: Message[];
  /** Tool declarations carried by the `system` messages. */
  readonly tools: readonly Tool[];
  readonly options: SimpleStreamOptions | undefined;
  readonly provider: string;
  readonly model: string;
}

export interface MouthpieceFixture {
  readonly store: SqliteStore;
  readonly server: AdminServer;
  readonly configStore: RuntimeConfigurationStore;
  readonly secrets: SecretStore;
  readonly faux: FauxProviderHandle;
  readonly cookie: string;
  /** Every request the Faux provider served, in order. */
  readonly seen: SeenRequest[];
  /** Queues one scripted reply; each queued reply records its request in `seen`. */
  reply(message: AssistantMessage | string): void;
  /** `POST /api/mouthpiece/drafts` as the signed-in panel session. */
  draft(body: unknown, init?: RequestInit): Promise<Response>;
  /** Creates an API key of one mode through the real panel route. */
  apiKey(mode: 'read' | 'read_write' | 'read_paid' | 'all'): Promise<string>;
}

export interface MouthpieceFixtureOptions {
  readonly transform?: (config: FixtureConfig) => void;
  readonly persona?: string;
}

export function request(path: string, init: RequestInit = {}): Request {
  return new Request(`http://127.0.0.1:8899${path}`, init);
}

export function jsonPost(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

// Error and success payloads are asserted structurally.
export async function readJson(response: Response): Promise<any> {
  return await response.json();
}

export async function mouthpieceFixture(options: MouthpieceFixtureOptions = {}): Promise<MouthpieceFixture> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-mouthpiece-'));
  const configPath = join(directory, 'config.jsonc');
  const staticDir = join(directory, 'bundle');
  await mkdir(join(staticDir, 'static'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>admin</title>');
  await writeTestConfig(
    directory,
    configPath,
    testConfigJsonc(directory, (config) => {
      config.admin = {
        enabled: true,
        host: '127.0.0.1',
        port: 8899,
        session_ttl_hours: 12,
        static_dir: staticDir.replaceAll('\\', '/'),
      };
      options.transform?.(config);
    }),
    options.persona ?? PERSONA,
  );
  const loaded = await loadConfig(configPath);
  const faux = fauxProvider({
    provider: 'agent',
    models: [
      { id: 'agent-model', reasoning: true, input: ['text', 'image'], contextWindow: 200_000, maxTokens: 32_768 },
    ],
  });
  const configStore = await testConfigStore(loaded, fauxRegistry(faux));
  const store = await SqliteStore.open(loaded.config);
  const secrets = new SecretStore();
  secrets.remember(FIXTURE_SECRET);
  const server = new AdminServer({ store, configStore, secrets });
  afterThisTest(
    async () => {
      await server.stop();
      if (store.db.open) {
        store.close();
      }
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
    () => {
      throw new Error('mouthpieceFixture must be opened inside a test');
    },
  );
  await createAdminAccount(store.orm, { username: 'owner', password: PASSWORD });
  const login = await server.handle(request('/api/auth/login', jsonPost({ username: 'owner', password: PASSWORD })));
  expect(login.status).toBe(200);
  const setCookie = login.headers.get('set-cookie');
  if (setCookie === null) {
    throw new Error('Expected a session cookie');
  }
  const cookie = setCookie.slice(0, setCookie.indexOf(';'));
  const seen: SeenRequest[] = [];
  return {
    store,
    server,
    configStore,
    secrets,
    faux,
    cookie,
    seen,
    reply(message) {
      faux.appendResponses([
        (context, streamOptions, _state, model) => {
          // Pi hands a provider the prompt and the tool declarations on the
          // transcript's `system` messages.
          const system = context.messages.filter((entry) => entry.role === 'system');
          seen.push({
            systemPrompt: system
              .map((entry) => [messageText(entry), ...Object.values(entry.sections ?? {})].join('\n\n'))
              .join('\n\n'),
            messages: context.messages.filter((entry) => entry.role !== 'system'),
            tools: system.flatMap((entry) => entry.toolsAdded ?? []),
            options: streamOptions,
            provider: model.provider,
            model: model.id,
          });
          return typeof message === 'string' ? fauxAssistantMessage(message) : message;
        },
      ]);
    },
    draft: (body, init = {}) => {
      const base = jsonPost(body, { cookie });
      return server.handle(request(DRAFTS_PATH, { ...base, ...init, headers: { ...base.headers, ...init.headers } }));
    },
    async apiKey(mode) {
      const response = await server.handle(
        request('/api/api-keys', jsonPost({ name: `mouthpiece-${mode}`, mode }, { cookie })),
      );
      expect(response.status).toBe(200);
      return (await readJson(response)).key as string;
    },
  };
}

function messageText(message: { readonly content: unknown }): string {
  const content = message.content;
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    throw new Error('Unexpected message content');
  }
  return content
    .map((part: { readonly type?: unknown; readonly text?: unknown }) =>
      part.type === 'text' && typeof part.text === 'string' ? part.text : '',
    )
    .join('');
}

/** The single user message of a draft request, as text. */
export function userText(seen: SeenRequest): string {
  expect(seen.messages).toHaveLength(1);
  const message = seen.messages[0];
  if (message === undefined || message.role !== 'user') {
    throw new Error('Expected exactly one user message');
  }
  return messageText(message);
}

/**
 * Splits a user message into its runtime blocks. The parse is deliberately the
 * naive one a model would do — first opening tag to the next closing tag — so a
 * payload that could close or forge a block shows up as a wrong block here.
 */
export function blocks(text: string): { readonly name: string; readonly body: string }[] {
  return [...text.matchAll(/<([a-z_]+)>\n([\s\S]*?)\n<\/\1>/g)].map((match) => ({
    name: match[1] ?? '',
    body: match[2] ?? '',
  }));
}

/** Row counts of every table, for "nothing else was written" assertions. */
export function tableCounts(store: SqliteStore): Record<string, bigint> {
  const tables = store.db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const counts: Record<string, bigint> = {};
  for (const { name } of tables) {
    // FTS shadow tables are implementation detail of their virtual table.
    const row = store.db.prepare<[], { n: bigint }>(`SELECT COUNT(*) AS n FROM "${name}"`).get();
    counts[name] = row?.n ?? 0n;
  }
  return counts;
}
