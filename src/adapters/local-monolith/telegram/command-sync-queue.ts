/**
 * Single-flight queue for per-chat Telegram command menu reconciliation.
 *
 * One pass runs per Bot identity at a time, independent of the live instance:
 * a token rotation for the same Bot serializes behind the retired instance's
 * in-flight request instead of racing it. Requests arriving during a pass only
 * mark it dirty; the pass either replans from the newest configuration before
 * its next API call or a single follow-up pass runs after it settles.
 */
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { syncTelegramCommandScopes } from './command-scopes.ts';
import type { RunningTelegram } from './connection-support.ts';

export interface TelegramCommandScopeQueueOptions {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly now: () => Date;
  readonly initialRetryMs: number;
  readonly maxRetryMs: number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly isCurrent: (instance: RunningTelegram) => boolean;
  readonly redact: (error: unknown) => string;
  readonly logError: (error: unknown) => void;
}

export interface TelegramCommandScopeRequest {
  readonly initial?: boolean;
  readonly migration?: boolean;
  /** Destination IDs named by new migration notices. */
  readonly migrationTargets?: readonly bigint[];
}

interface BotQueue {
  running: boolean;
  dirty: boolean;
  pendingInstance: RunningTelegram | undefined;
  pendingInitial: boolean;
  pendingMigration: boolean;
  readonly pendingMigrationTargets: Set<number>;
  /** Untracked cleanup IDs that have not yet been handled or persisted. */
  readonly cleanupCandidates: Set<number>;
  readonly waiters: (() => void)[];
  retryAttempt: number;
  retryWake: AbortController | undefined;
}

export class TelegramCommandScopeQueue {
  readonly #options: TelegramCommandScopeQueueOptions;
  readonly #queues = new Map<number, BotQueue>();
  readonly #maxAttempts: number;

  constructor(options: TelegramCommandScopeQueueOptions) {
    this.#options = options;
    const ratio = options.maxRetryMs / Math.max(1, options.initialRetryMs);
    this.#maxAttempts = Math.max(6, Math.ceil(Math.log2(Math.max(1, ratio))) + 2);
  }

  /** Requests a reconciliation pass for one live instance. */
  request(instance: RunningTelegram, request: TelegramCommandScopeRequest = {}): Promise<void> {
    if (!this.#options.isCurrent(instance)) {
      return Promise.resolve();
    }
    const botId = instance.me.id;
    let queue = this.#queues.get(botId);
    if (queue === undefined) {
      queue = {
        running: false,
        dirty: false,
        pendingInstance: undefined,
        pendingInitial: false,
        pendingMigration: false,
        pendingMigrationTargets: new Set(),
        cleanupCandidates: new Set(),
        waiters: [],
        retryAttempt: 0,
        retryWake: undefined,
      };
      this.#queues.set(botId, queue);
    }
    queue.pendingInstance = instance;
    if (request.initial === true) {
      queue.pendingInitial = true;
    }
    if (request.migration === true || (request.migrationTargets?.length ?? 0) > 0) {
      queue.pendingMigration = true;
      for (const target of request.migrationTargets ?? []) {
        queue.pendingMigrationTargets.add(Number(target));
      }
    }
    queue.dirty = true;
    queue.retryAttempt = 0;
    queue.retryWake?.abort();
    const done = new Promise<void>((resolve) => {
      queue.waiters.push(resolve);
    });
    this.#ensureRunning(botId, queue);
    return done;
  }

  /** Cancels a pending retry wait when an instance stops or is replaced. */
  cancel(instance: RunningTelegram): void {
    const queue = this.#queues.get(instance.me.id);
    if (queue === undefined) {
      return;
    }
    if (queue.pendingInstance === instance) {
      queue.retryWake?.abort();
      queue.pendingInstance = undefined;
      queue.pendingInitial = false;
      queue.pendingMigration = false;
      queue.pendingMigrationTargets.clear();
    }
  }

  #ensureRunning(botId: number, queue: BotQueue): void {
    if (queue.running) {
      return;
    }
    queue.running = true;
    void this.#run(botId, queue);
  }

  async #run(botId: number, queue: BotQueue): Promise<void> {
    let failed = false;
    try {
      while (true) {
        const instance = queue.pendingInstance;
        if (instance === undefined || !this.#options.isCurrent(instance)) {
          return;
        }
        const passWaiters = queue.waiters.splice(0);
        const initial = queue.pendingInitial;
        const migration = queue.pendingMigration;
        const migrationTargets = new Set(queue.pendingMigrationTargets);
        queue.pendingInitial = false;
        queue.pendingMigration = false;
        queue.pendingMigrationTargets.clear();
        queue.dirty = false;
        const result = await syncTelegramCommandScopes({
          store: this.#options.store,
          configStore: this.#options.configStore,
          instance,
          initial,
          migration,
          migrationTargets,
          cleanupCandidates: queue.cleanupCandidates,
          isCurrent: () => this.#options.isCurrent(instance),
          now: this.#options.now,
          redact: this.#options.redact,
        });
        for (const resolve of passWaiters) {
          resolve();
        }
        if (queue.dirty) {
          continue;
        }
        if (result.aborted || !this.#options.isCurrent(instance)) {
          return;
        }
        if (!result.retry) {
          queue.retryAttempt = 0;
          return;
        }
        queue.retryAttempt += 1;
        if (queue.retryAttempt > this.#maxAttempts) {
          return;
        }
        const backoff = Math.min(
          Math.max(this.#options.initialRetryMs * 2 ** (queue.retryAttempt - 1), result.retryAfterMs ?? 0),
          this.#options.maxRetryMs,
        );
        const wake = new AbortController();
        queue.retryWake = wake;
        try {
          await this.#wait(backoff, wake.signal);
        } finally {
          if (queue.retryWake === wake) {
            queue.retryWake = undefined;
          }
        }
        if (queue.dirty) {
          continue;
        }
        if (!this.#options.isCurrent(instance)) {
          return;
        }
      }
    } catch (error) {
      failed = true;
      this.#options.logError(error);
    } finally {
      queue.running = false;
      queue.retryWake = undefined;
      if (
        !failed &&
        queue.dirty &&
        queue.pendingInstance !== undefined &&
        this.#options.isCurrent(queue.pendingInstance)
      ) {
        this.#ensureRunning(botId, queue);
      } else {
        for (const resolve of queue.waiters.splice(0)) {
          resolve();
        }
      }
    }
  }

  async #wait(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return;
    }
    const sleeper = this.#options.sleep(ms, signal);
    const aborted = new Promise<'aborted'>((resolve) => {
      signal.addEventListener('abort', () => resolve('aborted'), { once: true });
    });
    try {
      await Promise.race([sleeper.then(() => 'slept' as const), aborted]);
    } catch (error) {
      if (!signal.aborted) {
        throw error;
      }
    }
  }
}
