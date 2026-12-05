/**
 * Harness for the Discord connection manager: a real SQLite store, a real
 * connection registry and a fake Discord link (REST transport plus Gateway
 * event source) that never reaches the network.
 *
 * The fake records what the manager asks of it (the token check, opening the
 * session, destroying it), which is how the tests assert that a replaced
 * connection leaks no session and that a stopped one never started.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiscordAPIError, RateLimitError } from '@discordjs/rest';
import { vi } from 'vitest';
import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import { SqliteStore } from '../../src/adapters/local-monolith/database.ts';
import type { DiscordChannelDirectory } from '../../src/adapters/local-monolith/discord/channels.ts';
import { DiscordReadiness } from '../../src/adapters/local-monolith/discord/connection-support.ts';
import type { DiscordEventHandler } from '../../src/adapters/local-monolith/discord/events.ts';
import type { DiscordIdentity } from '../../src/adapters/local-monolith/discord/identity.ts';
import {
  type DiscordConnectionHooks,
  DiscordConnectionManager,
  type DiscordConnectionManagerOptions,
} from '../../src/adapters/local-monolith/discord/index.ts';
import { DiscordInstanceHolder } from '../../src/adapters/local-monolith/discord/instance.ts';
import type {
  DiscordCurrentUser,
  DiscordGateway,
  DiscordGatewayEvent,
  DiscordLink,
  DiscordTransport,
} from '../../src/adapters/local-monolith/discord/transport.ts';
import { ImConnectionRegistry, type ImConnectionState } from '../../src/platform/im-connection.ts';
import { keychainPath } from '../../src/platform/keychain.ts';
import type { RuntimeConfigurationStore } from '../../src/platform/runtime-config.ts';
import { SecretStore } from '../../src/platform/secrets.ts';
import { type DiscordOnlyFixtureConfig, testDiscordConfigJsonc } from '../fixtures/discord-config.ts';
import { testConfigStore, writeTestConfig, writeTestKeychain } from '../helpers.ts';

export type FixtureTokenMode = 'jar' | 'absent' | 'unreadable';

export const DISCORD_TOKEN = 'discord-secret';
export const BOT_USER_ID = '1100000000000000042';
export const APPLICATION_ID = '1100000000000000099';

/** A deterministic bot identity for a token. */
export function userOf(token: string): DiscordCurrentUser {
  return { id: token === DISCORD_TOKEN ? BOT_USER_ID : `${BOT_USER_ID.slice(0, -2)}43`, username: `bot-${token}` };
}

/** The failure the real REST client raises for a rejected token. */
export function restUnauthorized(): Error {
  return new DiscordAPIError(
    { message: '401: Unauthorized', code: 0 },
    0,
    401,
    'GET',
    'https://discord.test/api/v10/users/@me',
    {},
  );
}

/** The failure the real REST client raises when Discord asks it to wait. */
export function restRateLimited(retryAfterMs: number): Error {
  return new RateLimitError({
    timeToReset: retryAfterMs,
    limit: 1,
    method: 'GET',
    hash: 'hash',
    url: 'https://discord.test/api/v10/users/@me',
    route: '/users/@me',
    majorParameter: 'global',
    global: false,
    retryAfter: retryAfterMs,
    sublimitTimeout: 0,
    scope: 'user',
  });
}

/** The failure the real REST client raises when the network is down. */
export function restUnreachable(): Error {
  return new TypeError('fetch failed');
}

/** One Gateway session as the manager sees it. */
export class FakeGateway implements DiscordGateway {
  readonly token: string;
  listener: ((event: DiscordGatewayEvent) => void) | undefined;
  connectCalls = 0;
  destroyCount = 0;
  readonly #behavior: (gateway: FakeGateway) => Promise<void>;

  constructor(token: string, behavior: (gateway: FakeGateway) => Promise<void>) {
    this.token = token;
    this.#behavior = behavior;
  }

  subscribe(listener: (event: DiscordGatewayEvent) => void): void {
    this.listener = listener;
  }

  connect(): Promise<void> {
    this.connectCalls += 1;
    return this.#behavior(this);
  }

  async destroy(): Promise<void> {
    this.destroyCount += 1;
    this.listener = undefined;
  }

  get destroyed(): boolean {
    return this.destroyCount > 0;
  }

  /** What the SDK would report; ignored once the session was destroyed, like the real one. */
  emit(event: DiscordGatewayEvent): void {
    this.listener?.(event);
  }

  /** Reports the session ready for `user`. */
  ready(user: DiscordCurrentUser = userOf(this.token)): void {
    this.emit({ kind: 'ready', user, applicationId: APPLICATION_ID });
  }
}

export interface FakeLink extends DiscordLink {
  readonly gateway: FakeGateway;
  readonly token: string;
  tokenChecks: number;
}

/** A backoff that never elapses by itself and ends the moment the manager aborts it. */
export const waitsForAbort = (_ms: number, signal: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });

/** The default Gateway: identifies at once, like a healthy connection. */
export const connectsAtOnce = async (gateway: FakeGateway): Promise<void> => {
  gateway.ready();
};

export interface FixtureOptions {
  readonly token?: FixtureTokenMode;
  /** The token check of the n-th link the manager creates; the last one is reused. */
  readonly user?: readonly ((token: string, signal: AbortSignal) => Promise<DiscordCurrentUser>)[];
  /** How the n-th Gateway opens its session; the last one is reused. */
  readonly connect?: readonly ((gateway: FakeGateway) => Promise<void>)[];
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly abortInvocations?: (ids: readonly bigint[], reason: string) => number;
  readonly abortGraceMs?: number;
  readonly connectTimeoutMs?: number;
  /** How long a session may take to close before the stop moves on (default 50 ms). */
  readonly stopTimeoutMs?: number;
  /** Observes the readiness gate closing after a transition. */
  readonly onSettled?: () => void;
  /** Builds the event handler a connected instance gets, over the channel directory of its session. */
  readonly createEvents?: (
    me: DiscordIdentity,
    channels: DiscordChannelDirectory,
    lifetime: AbortSignal,
  ) => DiscordEventHandler;
  /**
   * Replaces parts of every link's REST transport with a fake of the test's own.
   * The token check is not replaceable: it is the counted, queued `user` behavior.
   */
  readonly transport?: Partial<Omit<DiscordTransport, 'getCurrentUser'>>;
  /** Edits the fixture's configuration before it is written. */
  readonly config?: (config: DiscordOnlyFixtureConfig) => void;
}

const NOW = '2026-01-01T00:00:00.000Z';

/** What a manager needs from its surroundings; the harness builds the rest. */
export interface ManagerParts {
  readonly store: SqliteStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly secrets: SecretStore;
}

/** A manager over fake links, with everything it did recorded. */
export interface ManagerHarness {
  readonly manager: DiscordConnectionManager;
  readonly holder: DiscordInstanceHolder;
  readonly connections: ImConnectionRegistry;
  readonly readiness: DiscordReadiness;
  readonly links: FakeLink[];
  readonly sleeps: number[];
  readonly events: Record<string, unknown>[];
  readonly activityStops: number[];
  readonly aborted: { readonly ids: readonly bigint[]; readonly reason: string }[];
  readonly identities: DiscordIdentity[];
  readonly hooks: DiscordConnectionHooks;
  status(): ImConnectionState;
  waitForStatus(predicate: (state: ImConnectionState) => boolean, timeoutMs?: number): Promise<void>;
  /** The logged events with this name. */
  logged(event: string): Record<string, unknown>[];
  /** Stops capturing the event log. */
  release(): void;
}

/** The entry for the n-th link: the n-th one, or the last when the list is shorter. */
function behaviorOf<T>(list: readonly T[] | undefined, index: number): T | undefined {
  return list === undefined || list.length === 0 ? undefined : list[Math.min(index, list.length - 1)];
}

/** Builds a `DiscordConnectionManager` over `parts` with every wire replaced by a fake. */
export function buildManagerHarness(parts: ManagerParts, options: FixtureOptions = {}): ManagerHarness {
  const connections = new ImConnectionRegistry(() => new Date(NOW));
  const readiness = new DiscordReadiness(connections);
  const holder = new DiscordInstanceHolder();
  const links: FakeLink[] = [];
  const sleeps: number[] = [];
  const events: Record<string, unknown>[] = [];
  const activityStops: number[] = [];
  const aborted: { ids: readonly bigint[]; reason: string }[] = [];
  const identities: DiscordIdentity[] = [];
  let linkCount = 0;
  const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    const line = String(args[0] ?? '');
    if (!line.startsWith('{')) {
      return;
    }
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.event === 'string') {
        events.push(parsed);
      }
    } catch {
      // Not an event line.
    }
  });
  const managerOptions: DiscordConnectionManagerOptions = {
    store: parts.store,
    configStore: parts.configStore,
    secrets: parts.secrets,
    connections,
    readiness,
    holder,
    stopActivity: () => activityStops.push(Date.now()),
    abortInvocations: (ids, reason) => {
      aborted.push({ ids, reason });
      return options.abortInvocations?.(ids, reason) ?? ids.length;
    },
    createLink: (value) => {
      // The n-th link takes the n-th entry; every later one reuses the last.
      const index = linkCount;
      linkCount += 1;
      const user = behaviorOf(options.user, index) ?? (() => Promise.resolve(userOf(value)));
      const behavior = behaviorOf(options.connect, index) ?? connectsAtOnce;
      const link: FakeLink = {
        token: value,
        tokenChecks: 0,
        gateway: new FakeGateway(value, behavior),
        transport: {
          getCurrentUser: async (signal) => {
            link.tokenChecks += 1;
            return await user(value, signal);
          },
          // The lifecycle tests never publish; delivery has its own fake.
          createMessage: () => Promise.reject(new Error('this fake link does not send')),
          getMessage: () => Promise.reject(new Error('this fake link reads no messages')),
          getGuildMember: () => Promise.resolve(null),
          sendTyping: () => Promise.resolve(),
          registerCommands: () => Promise.resolve(),
          respondToInteraction: () => Promise.resolve(),
          editInteractionResponse: () => Promise.resolve(),
          deleteInteractionResponse: () => Promise.resolve(),
          createInteractionFollowup: () => Promise.resolve(),
          ...options.transport,
        } satisfies DiscordTransport,
      };
      links.push(link);
      return link;
    },
    now: () => new Date(NOW),
    retry: {
      initialMs: 1,
      maxMs: 60_000,
      sleep:
        options.sleep ??
        (async (ms) => {
          sleeps.push(ms);
        }),
    },
    stopTimeoutMs: options.stopTimeoutMs ?? 50,
    abortGraceMs: options.abortGraceMs ?? 50,
    ...(options.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: options.connectTimeoutMs }),
    ...(options.onSettled === undefined ? {} : { onSettled: options.onSettled }),
  };
  const manager = new DiscordConnectionManager(managerOptions);
  const hooks: DiscordConnectionHooks = {
    createEvents: (me, channels, lifetime) => {
      identities.push(me);
      return (
        options.createEvents?.(me, channels, lifetime) ?? {
          messageCreate: () => undefined,
          messageUpdate: () => undefined,
          interactionCreate: () => undefined,
        }
      );
    },
  };
  return {
    manager,
    holder,
    connections,
    readiness,
    links,
    sleeps,
    events,
    activityStops,
    aborted,
    identities,
    hooks,
    status: () => connections.get('discord'),
    waitForStatus: (predicate, timeoutMs = 5_000) => waitUntil(() => predicate(connections.get('discord')), timeoutMs),
    logged: (event) => events.filter((entry) => entry.event === event),
    release: () => log.mockRestore(),
  };
}

export interface ConnectionFixture extends ManagerHarness {
  readonly directory: string;
  readonly configPath: string;
  readonly store: SqliteStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly secrets: SecretStore;
  readonly token: string;
  /** Run first by `close`: whatever a test built on top of the fixture has to stop before the store goes. */
  readonly beforeClose: (() => void)[];
  close(): Promise<void>;
}

const openFixtures: ConnectionFixture[] = [];

export async function closeConnectionFixtures(): Promise<void> {
  for (const fixture of openFixtures.splice(0)) {
    await fixture.close();
  }
}

export async function openConnectionFixture(options: FixtureOptions = {}): Promise<ConnectionFixture> {
  const directory = await mkdtemp(join(tmpdir(), 'surowan-dc-connection-'));
  const configPath = join(directory, 'config.jsonc');
  const mode = options.token ?? 'jar';
  const json = testDiscordConfigJsonc(directory, (config) => {
    if (mode === 'absent') {
      delete config.discord.token;
    }
    if (mode === 'unreadable') {
      config.discord.token = { jar: 'not-in-the-key-jar' };
    }
    options.config?.(config);
  });
  await writeTestConfig(directory, configPath, json);
  await writeTestKeychain(directory, { discord: DISCORD_TOKEN });
  const loaded = await loadConfig(configPath);
  const store = await SqliteStore.open(loaded.config);
  const configStore = await testConfigStore({ config: loaded.config, hash: loaded.hash, configPath });
  const secrets = new SecretStore(keychainPath(configPath));
  const harness = buildManagerHarness({ store, configStore, secrets }, options);
  const fixture: ConnectionFixture = {
    ...harness,
    directory,
    configPath,
    store,
    configStore,
    secrets,
    token: DISCORD_TOKEN,
    beforeClose: [],
    close: async () => {
      for (const stop of fixture.beforeClose.splice(0)) {
        stop();
      }
      harness.release();
      await harness.manager.shutdown();
      store.close();
      const index = openFixtures.indexOf(fixture);
      if (index >= 0) {
        openFixtures.splice(index, 1);
      }
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
  openFixtures.push(fixture);
  return fixture;
}

export async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('timed out waiting for the Discord connection manager');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
