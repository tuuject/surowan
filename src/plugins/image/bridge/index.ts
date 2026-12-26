import type { Orm } from '../../../store/store.ts';
import type { PluginTasks } from '../../service.ts';
import { conversationMaySubmit, isGeneratedMedia } from '../conversations.ts';
import type { ImageService } from '../service.ts';
import { createLibrary } from './library.ts';
import { createReconcile } from './reconcile.ts';
import type { ToolImageAccess } from './shared.ts';
import { createSubmission } from './submission.ts';

/**
 * The bridge between the image core and the agent tool surface.
 *
 * The tools live for one invocation; this object owns everything that has to
 * outlive them: media-to-asset input translation, idempotent submission,
 * long-task creation, and completion reconciliation (generation settles → task
 * completes → scheduler delivers a receipt into the conversation, where the
 * model decides whether and what to send). The halves live beside this entry:
 * `submission.ts` (the paid path), `reconcile.ts` (delivery and task
 * settlement), `library.ts` (the agent-facing assets).
 */

/** The image core pieces the bridge halves need; owned by `ImageService`. */
export interface ImageCoreHandle {
  readonly generations: ImageService['core']['generations'];
  readonly images: ImageService['core']['images'];
  readonly prompts: ImageService['core']['prompts'];
  readonly config: ImageService['core']['config'];
}

export interface ImageBridgeOptions {
  readonly service: ImageService;
  readonly orm: Orm;
  /** This plugin's waiting tasks, which the outcomes settle. */
  readonly tasks: PluginTasks;
  /**
   * Whether one generation may execute in this process. It answers false while
   * the generation's host cannot act (Telegram stopped, connecting or
   * misconfigured), so work that belongs to that host stays queued instead of
   * running without a transport. Absent means every generation may run.
   */
  readonly eligible?: (generation: { readonly id: string; readonly actorId: string }) => boolean;
  readonly toolImages: ToolImageAccess;
}

export function createImageBridge(options: ImageBridgeOptions) {
  const { service, orm, tasks, toolImages } = options;
  const core: ImageCoreHandle = service.core;

  function enabled(): boolean {
    return core.config.hasValidConfig();
  }

  /** Whether this conversation may submit new generations: configured, and allowed by its host. */
  function enabledFor(conversationId: bigint): boolean {
    return enabled() && conversationMaySubmit(orm, conversationId);
  }

  /** Whether this process may execute one generation at all. */
  function canExecute(generation: { readonly id: string; readonly actorId: string }): boolean {
    return options.eligible?.(generation) ?? true;
  }

  const submission = createSubmission({
    core,
    enabledFor,
    toolImages,
    isGeneratedMedia: (mediaId) => isGeneratedMedia(orm, mediaId),
  });
  const reconcileHalf = createReconcile({ core, tasks, canExecute });
  const library = createLibrary({ core });

  const unsubscribe = service.core.onFinished((generationId) => {
    try {
      reconcileHalf.reconcileOne(generationId);
    } catch {
      // Listener errors are logged inside the core; reconciliation is retried
      // by the next explicit reload/reconcile call.
    }
  });

  function stop(): void {
    unsubscribe();
  }

  return {
    enabled,
    enabledFor,
    toolImages,
    submit: submission.submit,
    sendableOutputs: reconcileHalf.sendableOutputs,
    assetInfo: reconcileHalf.assetInfo,
    assetBytes: reconcileHalf.assetBytes,
    reconcile: reconcileHalf.reconcile,
    stop,
    /** The live model directory shared by Agent discovery and Admin views; no credentials. */
    modelList: () => core.config.publicModels(),
    agentAssets: library.agentAssets,
    agentAsset: library.agentAsset,
    agentPromptAssets: library.agentPromptAssets,
    isAgentPromptVisible: library.isAgentPromptVisible,
    agentAssetLibrary: library.agentAssetLibrary,
    agentPromptLibrary: library.agentPromptLibrary,
  };
}

export type ImageBridge = ReturnType<typeof createImageBridge>;

/** What the agent tools use of it. */
export type ImageToolBridge = Pick<
  ImageBridge,
  | 'enabledFor'
  | 'toolImages'
  | 'submit'
  | 'modelList'
  | 'agentAssets'
  | 'agentAsset'
  | 'agentPromptAssets'
  | 'isAgentPromptVisible'
>;
