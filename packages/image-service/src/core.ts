import { createImageService, createPromptService, type ImageService, type PromptService } from './assets.ts';
import { type ImageConfigHandle, type ImageConfigSnapshot, ImageConfigStore } from './config.ts';
import type { GenerationStatus } from './contracts.ts';
import type { ImageDatabase } from './db.ts';
import { createGenerationService, type GenerationService } from './generations.ts';
import type { ImageStore } from './image-store.ts';
import type { ImageProviderAdapter, ProviderPayloadAudit } from './provider.ts';
import { GenerationWorker } from './worker/index.ts';
import type { AttemptSettled } from './worker/support.ts';

/**
 * The assembled image generation core. It owns prompts, images, generations, the
 * provider adapter and the worker, and it deliberately owns nothing else: no HTTP
 * server, no MCP endpoint, no database connection, no file watcher, no auth. The
 * host opens the database, prepares configuration snapshots and injects them via
 * `config.updateConfig`; `stop()` waits for in-flight provider work to settle.
 */
export type ImageCoreOptions = {
  db: ImageDatabase;
  store: ImageStore;
  providerAdapter: ImageProviderAdapter;
  startWorker: boolean;
  concurrency: number;
  providerTimeoutMs: number;
  shutdownTimeoutMs?: number;
  logger?: { warn: (message: string) => void } | null;
  /** Supply when the host wants to own the config store; a fresh one is created otherwise. */
  configStore?: ImageConfigStore;
  /** Limits which generations this process may execute; see GenerationWorkerDeps. */
  executionEligibility?: (generation: { readonly id: string; readonly actorId: string }) => boolean;
  /** Debug snapshots of provider exchanges; absent means they are never recorded. */
  payloadAudit?: ProviderPayloadAudit;
  /**
   * Called with an attempt's id once its row holds its final status and usage,
   * inside the transaction that wrote them; the host copies any reported
   * charge into its own ledger. Absent means nothing is notified. It must
   * finish synchronously: the transaction commits as soon as it returns, so
   * the `undefined` return type rejects an async callback at compile time.
   */
  attemptSettled?: AttemptSettled;
};

export type ImageCore = ReturnType<typeof createImageCore>;

export function createImageCore(options: ImageCoreOptions) {
  const config = options.configStore ?? new ImageConfigStore();
  const redactor = config.redactor;
  const prompts = createPromptService({ db: options.db });
  const images = createImageService({ db: options.db, store: options.store });
  const provider = options.providerAdapter;
  const worker = new GenerationWorker({
    db: options.db,
    config,
    images,
    store: options.store,
    provider,
    concurrency: options.concurrency,
    providerTimeoutMs: options.providerTimeoutMs,
    ...(options.shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs: options.shutdownTimeoutMs }),
    ...(options.executionEligibility === undefined ? {} : { executionEligibility: options.executionEligibility }),
    ...(options.payloadAudit === undefined ? {} : { payloadAudit: options.payloadAudit }),
    ...(options.attemptSettled === undefined ? {} : { attemptSettled: options.attemptSettled }),
    logger: options.logger ?? null,
    redactor,
  });
  const generations = createGenerationService({
    db: options.db,
    prompts,
    images,
    config,
    enqueue: (generationId) => {
      worker.enqueue(generationId);
    },
  });

  if (options.startWorker) {
    worker.start();
  }

  return {
    prompts,
    images,
    generations,
    adapter: provider,
    worker,
    config,
    /** Publishes a validated configuration snapshot atomically; `undefined` reverts to the disabled state. */
    updateConfig: (snapshot: ImageConfigSnapshot | undefined): void => {
      config.updateConfig(snapshot);
    },
    /**
     * Registers a terminal-state listener (succeeded / partial / failed /
     * interrupted). Returns an unsubscribe function. Delivery stays the host's
     * job; this only tells the host that a generation settled.
     */
    onFinished: (listener: (generationId: string, status: GenerationStatus) => void): (() => void) => {
      worker.onFinished.add(listener);
      return () => worker.onFinished.delete(listener);
    },
    async stop(): Promise<void> {
      await worker.stop();
    },
  };
}

export type { GenerationService, ImageConfigHandle, ImageConfigSnapshot, ImageService, PromptService };
