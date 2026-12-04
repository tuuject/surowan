/**
 * The one Discord connection a serve process holds, from the first token check
 * to the last Gateway close.
 *
 * A bot token is hot configuration: the process outlives every Gateway session,
 * so this manager owns the entire lifecycle and the composition root only ever
 * calls `start`, `applyToken` and `shutdown`. A connection that cannot reach
 * Discord does not stop the process either; it reports a `network_error` and
 * retries with an exponential backoff capped at one minute.
 *
 * The manager is also the only place that knows a Discord instance stopped:
 * the stop pass invalidates everything already accepted for Discord
 * conversations (see `connection-stop.ts`), so a revoked token or a
 * replacement token cannot leave a queued reply from the old bot behind.
 */

import type {
  ImConnectionConfigError,
  ImConnectionRegistry,
  ImConnectionState,
} from '../../../platform/im-connection.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { logEvent } from '../runtime/support.ts';
import { DiscordConnector } from './connection-connect.ts';
import {
  type DiscordConnectionHooks,
  type DiscordReadiness,
  messageOf,
  type RunningDiscord,
  sameState,
  stateOfSource,
  waitFor,
} from './connection-support.ts';
import {
  abandonDiscordWork,
  DISCORD_STOPPED_REASON,
  restoreAbandonedReceipts,
  waitForDiscordInvocations,
} from './connection-stop.ts';
import { type DiscordTokenSource, resolveDiscordTokenSource } from './connection-token.ts';
import type { DiscordInstanceHolder } from './instance.ts';
import { createDiscordLink, type DiscordLinkFactory } from './transport.ts';

export type { DiscordConnectionHooks } from './connection-support.ts';
export { DiscordReadiness } from './connection-support.ts';

const DEFAULT_INITIAL_RETRY_MS = 1_000;
const DEFAULT_MAX_RETRY_MS = 60_000;
/**
 * The longest wait the manager takes from Discord's `Retry-After`. The generated
 * backoff is capped at a minute, but a wait Discord dictated is honored beyond
 * that; this only keeps a absurd value from overflowing the timer.
 */
const MAX_SERVER_WAIT_MS = 3_600_000;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const DEFAULT_ABORT_GRACE_MS = 10_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

export interface DiscordConnectionManagerOptions {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly secrets: SecretStore;
  readonly connections: ImConnectionRegistry;
  readonly readiness: DiscordReadiness;
  readonly holder: DiscordInstanceHolder;
  /** Stops every typing indicator the Discord host is showing. */
  readonly stopActivity: () => void;
  /** Interrupts the listed running invocations and returns how many were signalled. */
  readonly abortInvocations: (ids: readonly bigint[], reason: string) => number;
  /** Builds the REST and Gateway halves for a token; tests substitute it so nothing reaches the network. */
  readonly createLink?: DiscordLinkFactory;
  readonly now?: () => Date;
  readonly retry?: {
    readonly initialMs?: number;
    readonly maxMs?: number;
    /** Injectable wait so tests never spend real backoff. */
    readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  };
  /** How long a session may take to close before the stop moves on. */
  readonly stopTimeoutMs?: number;
  /** How long an interrupted run may take to persist its terminal state. */
  readonly abortGraceMs?: number;
  /** How long a first session may take to identify before the attempt counts as a network failure. */
  readonly connectTimeoutMs?: number;
  /**
   * Called after a transition releases the readiness gate. Work committed
   * during the transition must not wait for the Scheduler's longest poll interval.
   */
  readonly onSettled?: () => void;
}

type ConnectionRequest =
  | { readonly kind: 'activate'; readonly token: string }
  | { readonly kind: 'state'; readonly state: ImConnectionState };

/**
 * Owns the Discord instance and every transition between "no connection" and
 * "a live Gateway session for a bot". Only one request runs at a time; a newer
 * token aborts the retry the previous one is in.
 */
export class DiscordConnectionManager {
  readonly #store: BusinessStore;
  readonly #configStore: RuntimeConfigurationStore;
  readonly #secrets: SecretStore;
  readonly #connections: ImConnectionRegistry;
  readonly #readiness: DiscordReadiness;
  readonly #connector: DiscordConnector;
  readonly #stopActivity: () => void;
  readonly #abortInvocations: (ids: readonly bigint[], reason: string) => number;
  readonly #initialRetryMs: number;
  readonly #maxRetryMs: number;
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly #abortGraceMs: number;
  readonly #onSettled: (() => void) | undefined;
  readonly #now: () => Date;

  #hooks: DiscordConnectionHooks | undefined;
  #instance: RunningDiscord | undefined;
  #tail: Promise<void> = Promise.resolve();
  /** Network retries run beside the tail so a newer request never waits for them. */
  readonly #retries = new Set<Promise<void>>();
  #controller: AbortController | undefined;
  #pending: ConnectionRequest | undefined;
  #shuttingDown = false;
  /**
   * Counts the configuration applies this manager accepted. A startup token
   * lookup remembers the value it began with and gives up when it moved: a newer
   * apply already decided what the connection should be.
   */
  #applyGeneration = 0;
  /**
   * A session Discord ended for good while another request was pending. The
   * pending request is newer than the session's failure, so the failure waits
   * for it and only counts if the session is still the live one afterwards.
   */
  #deferredRejection: { readonly instance: RunningDiscord; readonly reason: ImConnectionConfigError } | undefined;

  constructor(options: DiscordConnectionManagerOptions) {
    this.#store = options.store;
    this.#configStore = options.configStore;
    this.#secrets = options.secrets;
    this.#connections = options.connections;
    this.#readiness = options.readiness;
    this.#stopActivity = options.stopActivity;
    this.#abortInvocations = options.abortInvocations;
    this.#now = options.now ?? ((): Date => new Date());
    this.#initialRetryMs = options.retry?.initialMs ?? DEFAULT_INITIAL_RETRY_MS;
    this.#maxRetryMs = options.retry?.maxMs ?? DEFAULT_MAX_RETRY_MS;
    this.#sleep = options.retry?.sleep ?? waitFor;
    this.#abortGraceMs = options.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;
    this.#onSettled = options.onSettled;
    this.#connector = new DiscordConnector({
      store: options.store,
      configStore: options.configStore,
      secrets: options.secrets,
      holder: options.holder,
      createLink: options.createLink ?? ((token) => createDiscordLink(token)),
      now: this.#now,
      connectTimeoutMs: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      stopTimeoutMs: options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
      hooks: () => this.#hooks,
      publish: (state) => this.#publish(state),
      onSessionRejected: (instance, reason) => this.#sessionRejected(instance, reason),
      adopt: (instance) => {
        this.#instance = instance;
      },
      isCurrent: (instance) => this.#instance === instance && !instance.stopped,
    });
  }

  isReady(): boolean {
    return this.#readiness.isReady();
  }

  /**
   * Resolves the configured token and opens the first connection. It returns
   * after the first attempt settles — connected, misconfigured, or the first
   * network failure — so a slow Discord never delays the rest of startup.
   */
  async start(hooks: DiscordConnectionHooks): Promise<void> {
    if (this.#hooks !== undefined) {
      throw new Error('Discord connection manager is already started');
    }
    this.#hooks = hooks;
    const generation = this.#applyGeneration;
    const source = await resolveDiscordTokenSource(this.#configStore.current().config, this.#secrets);
    if (generation !== this.#applyGeneration || this.#shuttingDown) {
      // The lookup was slow, and an apply or a shutdown decided in the meantime.
      return;
    }
    if (source.kind === 'unreadable') {
      logEvent('discord_token_unreadable', { error: source.message });
    }
    if (source.kind !== 'token') {
      this.#publish(stateOfSource(source, this.#now()));
      return;
    }
    await this.#enqueue({ kind: 'activate', token: source.token });
  }

  /**
   * Applies a published token. The caller (a configuration apply) never waits:
   * the HTTP response is long gone if the first attempt has to retry for a while.
   */
  applyToken(source: DiscordTokenSource): void {
    if (this.#hooks === undefined || this.#shuttingDown) {
      return;
    }
    this.#applyGeneration += 1;
    if (source.kind === 'unreadable') {
      logEvent('discord_token_unreadable', { error: source.message });
    }
    if (source.kind === 'token') {
      // Only while nothing is queued: a queued request is older than this apply
      // and would otherwise still run and replace the token this one confirms.
      if (this.#pending === undefined && this.#instance !== undefined && this.#instance.token === source.token) {
        return;
      }
      this.#request({ kind: 'activate', token: source.token });
      return;
    }
    this.#request({ kind: 'state', state: stateOfSource(source, this.#now()) });
  }

  /**
   * Applies what the Gateway told this session about the configured channels
   * to their Chats. A channel added to the configuration after the guild
   * listing arrived has no title until this runs.
   */
  syncChannels(): void {
    try {
      this.#connector.channels?.apply();
    } catch (error) {
      logEvent('discord_channels_failed', { error: this.#secrets.redact(messageOf(error)) });
    }
  }

  /** Waits for the requests applied so far to finish their first pass. */
  whenIdle(): Promise<void> {
    return this.#tail;
  }

  /**
   * Closes the Gateway session and every Discord-owned resource without
   * invalidating stored work: a process restart recovers queued and running
   * work by design.
   */
  async shutdown(): Promise<void> {
    this.#shuttingDown = true;
    this.#applyGeneration += 1;
    this.#deferredRejection = undefined;
    // Closed before anything is awaited and never reopened: from here on no
    // Discord work may start into an instance that is going away.
    this.#readiness.beginTransition();
    this.#controller?.abort();
    await this.#tail.catch(() => undefined);
    // A retry (even a superseded one) may still be unwinding; the store must
    // outlive whatever it writes.
    await Promise.all(this.#retries);
    this.#instance = undefined;
    await this.#connector.shutdown();
    this.#stopActivity();
  }

  #request(request: ConnectionRequest): void {
    if (this.#pending !== undefined && sameRequest(this.#pending, request)) {
      return;
    }
    if (
      request.kind === 'state' &&
      this.#pending === undefined &&
      this.#instance === undefined &&
      sameState(this.#connections.get('discord'), request.state)
    ) {
      return;
    }
    void this.#enqueue(request);
  }

  #enqueue(request: ConnectionRequest): Promise<void> {
    // The newest configuration wins: whatever the previous request was waiting
    // for (a token check, a retry backoff) is no longer what the user asked for.
    this.#controller?.abort();
    const controller = new AbortController();
    this.#controller = controller;
    this.#pending = request;
    // The configuration changed now, not when the queue reaches this request: an
    // already queued scheduler pass must not still see the old instance as ready.
    this.#readiness.beginTransition();
    const run = this.#tail.then(async () => {
      if (this.#shuttingDown || controller.signal.aborted) {
        this.#finish(request);
        return;
      }
      this.#readiness.beginTransition();
      try {
        if (request.kind === 'state') {
          await this.#applyState(request.state, controller.signal);
          this.#finish(request);
          return;
        }
        await this.#applyToken(request, controller);
      } catch (error) {
        logEvent('discord_connection_failed', { error: this.#secrets.redact(messageOf(error)) });
        this.#finish(request);
      }
    });
    this.#tail = run;
    return run;
  }

  async #applyState(state: ImConnectionState, signal: AbortSignal): Promise<void> {
    this.#publish(state);
    if (this.#instance !== undefined) {
      await this.#stopInstance(signal);
    }
  }

  async #applyToken(
    request: Extract<ConnectionRequest, { kind: 'activate' }>,
    controller: AbortController,
  ): Promise<void> {
    const { token } = request;
    this.#secrets.remember(token);
    if (this.#instance !== undefined) {
      if (this.#instance.token === token) {
        this.#finish(request);
        return;
      }
      await this.#stopInstance(controller.signal);
      if (controller.signal.aborted) {
        this.#finish(request);
        return;
      }
    }
    const outcome = await this.#connector.connect(token, controller.signal);
    if (outcome.kind === 'network' && !controller.signal.aborted && !this.#shuttingDown) {
      // Keep the transition (and the dedupe slot) until the retry settles: no
      // Discord work may start into a connection that does not exist yet.
      const retry = this.#retryUntilConnected(token, controller, request, outcome.retryAfterMs);
      this.#retries.add(retry);
      void retry.finally(() => this.#retries.delete(retry));
      return;
    }
    this.#finish(request);
  }

  async #retryUntilConnected(
    token: string,
    controller: AbortController,
    request: ConnectionRequest,
    firstDelayMs: number | undefined,
  ): Promise<void> {
    try {
      let attempt = 0;
      let delayMs = firstDelayMs;
      while (!controller.signal.aborted && !this.#shuttingDown) {
        attempt += 1;
        // Only the delay the manager generates is capped; a wait Discord asked for is honored.
        const wait =
          delayMs === undefined
            ? Math.min(this.#initialRetryMs * 2 ** (attempt - 1), this.#maxRetryMs)
            : Math.min(delayMs, MAX_SERVER_WAIT_MS);
        logEvent('discord_connection_retry', { attempt, delay_ms: wait });
        await this.#sleep(wait, controller.signal);
        if (controller.signal.aborted || this.#shuttingDown) {
          break;
        }
        const outcome = await this.#connector.connect(token, controller.signal);
        if (outcome.kind !== 'network') {
          break;
        }
        delayMs = outcome.retryAfterMs;
      }
    } catch (error) {
      // Nothing awaits this loop but shutdown, so a throw would surface as an
      // unhandled rejection and end the process. Same as a first attempt that
      // throws: the failure is logged and the attempt ends.
      logEvent('discord_connection_failed', { error: this.#secrets.redact(messageOf(error)) });
    } finally {
      this.#finish(request);
    }
  }

  #finish(request: ConnectionRequest): void {
    if (this.#pending !== request) {
      // A newer request owns the gate now; it will close it when it settles.
      return;
    }
    this.#pending = undefined;
    if (!this.#shuttingDown) {
      this.#readiness.endTransition();
    }
    this.#onSettled?.();
    const deferred = this.#deferredRejection;
    this.#deferredRejection = undefined;
    if (deferred !== undefined) {
      this.#sessionRejected(deferred.instance, deferred.reason);
    }
  }

  /**
   * Discord ended a live session for good (a rejected token, a refused session
   * shape). Only the manager's current session counts, and never over a pending
   * request: that request is the newer configuration, and when it replaces the
   * session the failure is moot.
   */
  #sessionRejected(instance: RunningDiscord, reason: ImConnectionConfigError): void {
    if (this.#shuttingDown || this.#instance !== instance) {
      return;
    }
    if (this.#pending !== undefined) {
      this.#deferredRejection = { instance, reason };
      return;
    }
    this.#request({ kind: 'state', state: { status: 'config_error', reason, since: this.#now().toISOString() } });
  }

  /**
   * The fixed stop pass: no new run may start, the session and activity stop,
   * every queued Discord batch and invocation is invalidated in one
   * transaction, running runs are interrupted and their receipts return to the
   * queue.
   */
  async #stopInstance(signal: AbortSignal): Promise<void> {
    const instance = this.#instance;
    this.#instance = undefined;
    if (instance !== undefined) {
      instance.stopped = true;
      await this.#connector.stop(instance);
    }
    this.#stopActivity();
    const abandoned = abandonDiscordWork(this.#store, this.#now());
    let signalled = 0;
    if (abandoned.runningInvocationIds.length > 0) {
      signalled = this.#abortInvocations(abandoned.runningInvocationIds, DISCORD_STOPPED_REASON);
      const stillRunning = await waitForDiscordInvocations(
        this.#store,
        abandoned.runningInvocations,
        this.#abortGraceMs,
        signal,
      );
      if (stillRunning.length > 0) {
        logEvent('discord_invocation_stop_timeout', {
          invocations: stillRunning.map((id) => id.toString()).join(','),
        });
      }
      restoreAbandonedReceipts(this.#store, abandoned.runningInvocations, this.#now());
    }
    logEvent('discord_stopped', {
      reason: DISCORD_STOPPED_REASON,
      expired_buckets: abandoned.expiredBuckets,
      aborted_invocations: abandoned.abortedInvocations,
      interrupted_invocations: signalled,
    });
  }

  #publish(state: ImConnectionState): void {
    const current = this.#connections.get('discord');
    // The last identity is useful to the panel in both non-running states, but
    // a live-identity network_error means "ready but flaky" and a startup one
    // must not: carrying a stale bot into it would let work start again.
    const inherited =
      state.bot === undefined && (state.status === 'disabled' || state.status === 'config_error')
        ? current.bot
        : undefined;
    const next: ImConnectionState = inherited === undefined ? state : { ...state, bot: inherited };
    if (sameState(current, next)) {
      return;
    }
    this.#connections.set('discord', next);
  }
}

function sameRequest(left: ConnectionRequest, right: ConnectionRequest): boolean {
  if (left.kind === 'activate' && right.kind === 'activate') {
    return left.token === right.token;
  }
  if (left.kind === 'state' && right.kind === 'state') {
    return sameState(left.state, right.state);
  }
  return false;
}
