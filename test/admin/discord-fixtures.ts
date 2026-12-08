/**
 * The panel the Discord connection-page suites share: a real configuration file,
 * key jar, reloader and AdminServer, with the token gateway the reloader hands
 * its resolved token to observed, so a test asserts what lands on disk and what a
 * connection manager would be given.
 */
import { readFile } from 'node:fs/promises';
import {
  type DiscordTokenSource,
  resolveDiscordTokenSource,
} from '../../src/adapters/local-monolith/discord/connection-token.ts';
import { createApiKey } from '../../src/ingress/admin/api-keys.ts';
import { AdminServer } from '../../src/ingress/admin/index.ts';
import { ImConnectionRegistry } from '../../src/platform/im-connection.ts';
import { keychainPath, updateKeychain } from '../../src/platform/keychain.ts';
import type { SecretStore } from '../../src/platform/secrets.ts';
import { setup } from '../config/reload-fixtures.ts';
import { createAdminAccount } from '../fixtures/admin-account.ts';
import { afterThisTest, type FixtureConfig } from '../helpers.ts';
import { PASSWORD, post, request, sessionCookie } from './fixtures.ts';

export interface Panel {
  readonly fixture: Awaited<ReturnType<typeof setup>>;
  readonly server: AdminServer;
  readonly connections: ImConnectionRegistry;
  /** What the reloader handed the connection manager, in order. */
  readonly published: DiscordTokenSource[];
  call(path: string, init?: RequestInit): Promise<Response>;
  /** The same request authorized by an API key instead of the session. */
  callWithKey(path: string, init?: RequestInit): Promise<Response>;
  configText(): Promise<string>;
  close(): Promise<void>;
}

export const DISCORD_SECTION = {
  token: { jar: 'discord' },
  process_bot_messages: false,
  bucket_window_seconds: 15,
  chats: [],
} satisfies NonNullable<FixtureConfig['discord']>;

async function panel(
  options: {
    readonly discord?: FixtureConfig['discord'] | null;
    readonly transform?: (config: FixtureConfig) => void;
    readonly unwired?: boolean;
    /** Stands in for the composition root's publish hook. */
    readonly onPublished?: () => void | Promise<void>;
  } = {},
): Promise<Panel> {
  const published: DiscordTokenSource[] = [];
  let secrets: SecretStore | undefined;
  const fixture = await setup({
    transform: (config) => {
      if (options.discord !== null) {
        config.discord = options.discord ?? structuredClone(DISCORD_SECTION);
      }
      options.transform?.(config);
    },
    discordConfig: {
      prepare: async (candidate) => await resolveDiscordTokenSource(candidate, secrets as SecretStore),
      publish: (source) => published.push(source),
    },
    ...(options.onPublished === undefined ? {} : { onPublished: options.onPublished }),
  });
  secrets = fixture.secrets;
  await updateKeychain(keychainPath(fixture.configPath), {
    add: { discord: 'discord-secret', 'discord-spare': 'discord-spare-secret' },
  });
  const connections = new ImConnectionRegistry();
  const server = new AdminServer({
    store: fixture.store,
    configStore: fixture.configStore,
    ...(options.unwired === true ? {} : { configReloader: fixture.reloader }),
    secrets: fixture.secrets,
    connections,
  });
  await createAdminAccount(fixture.store.orm, { username: 'owner', password: PASSWORD });
  const cookie = sessionCookie(await server.handle(post('/api/auth/login', { username: 'owner', password: PASSWORD })));
  const key = createApiKey(fixture.store.orm, 'discord-test', 'read_write').key;
  return {
    fixture,
    server,
    connections,
    published,
    call: (path, init = {}) =>
      server.handle(
        request(`/api${path}`, {
          ...init,
          headers: { cookie, origin: 'http://127.0.0.1:8899', ...(init.headers as Record<string, string>) },
        }),
      ),
    callWithKey: (path, init = {}) =>
      server.handle(
        request(`/api${path}`, {
          ...init,
          headers: { authorization: `Bearer ${key}`, ...(init.headers as Record<string, string>) },
        }),
      ),
    configText: () => readFile(fixture.configPath, 'utf8'),
    close: async () => {
      await server.stop();
      fixture.store.close();
    },
  };
}

/**
 * A panel closed when the test that opened it ends. The close is registered per
 * test, after the fixture's own temp-directory cleanup, so it runs first: the store
 * is released before its files are removed, whichever suite file the test is in.
 */
export async function started(options: Parameters<typeof panel>[0] = {}): Promise<Panel> {
  const p = await panel(options);
  afterThisTest(
    () => p.close(),
    () => undefined,
  );
  return p;
}

export function put(revision: string | null, body: unknown): RequestInit {
  return {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(revision === null ? {} : { 'if-match': revision }) },
    body: JSON.stringify(body),
  };
}

export const putToken = (revision: string | null, token: unknown): RequestInit => put(revision, { token });

export async function fileDiscord(p: Panel): Promise<Record<string, unknown>> {
  return (JSON.parse(await p.configText()) as { discord: Record<string, unknown> }).discord;
}

export const DEFAULT_TIMING = { bucket_window_seconds: 15, bucket_max_seconds: null, bucket_bump_seconds: 0 };
