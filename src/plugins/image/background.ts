import { capability, type ExecutableCapability } from '../../capabilities/execute-tool.ts';
import { createToolImageResolver } from '../../capabilities/media/tool-images.ts';
import type { GeneratedPictureRef } from '../../capabilities/send/picture-types.ts';
import type { RawConfig } from '../../platform/config/index.ts';
import { HOST_KINDS } from '../../platform/im-host/identity.ts';
import { recordImageAttemptCharge } from '../../store/cost-ledger.ts';
import type { PluginHost, PluginService, PreparedConfig, ServiceInvocationScope } from '../service.ts';
import { createImageBridge, type ImageBridge, type ImageToolBridge } from './bridge/index.ts';
import { generationEligibilityForHosts } from './conversations.ts';
import {
  createImageGenerateTool,
  createListImageModelsTool,
  createSearchImageAssetsTool,
  createSearchPromptAssetsTool,
} from './image.ts';
import { imagePanel } from './panel/index.ts';
import { simulateImageTools } from './replay.ts';
import { createImageService, type ImageService } from './service.ts';

/** The two halves of running image generation, and what resolves their credentials. */
export interface ImageGeneration {
  readonly service: ImageService;
  readonly bridge: ImageBridge;
  readonly secrets: Pick<PluginHost['secrets'], 'resolve'>;
}

/** The identity of a configuration without an image section; no snapshot version looks like it. */
const DISABLED_VERSION = 'disabled';

/**
 * Starts image generation with the process: the worker that calls the
 * providers, and the bridge that turns its outcomes into task receipts.
 */
export async function startImageGeneration(host: PluginHost): Promise<PluginService> {
  const { core, secrets, tasks, log } = host;
  if (core === undefined) {
    throw new Error('Image generation needs the core data its tables are declared in');
  }
  const { db, orm, config } = core;
  const eligible = generationEligibilityForHosts(orm, HOST_KINDS, core.isHostReady);
  const service = createImageService({ db }, config(), {
    logger: { warn: (message) => log('image_service_warning', { message }) },
    executionEligibility: eligible,
    recordPayloads: () => config().developer.record_model_payloads,
    attemptSettled: (attemptId) => {
      recordImageAttemptCharge(orm, attemptId);
    },
  });
  try {
    try {
      service.publishConfig(await service.prepareConfig(config(), secrets));
    } catch (error) {
      // An unusable image section leaves generation switched off; the panel,
      // where the section is repaired, still has to answer.
      log('image_service_warning', {
        message: secrets.redact(error instanceof Error ? error.message : String(error)),
      });
    }
    const bridge = createImageBridge({
      service,
      orm,
      tasks,
      eligible,
      toolImages: (target) => createToolImageResolver({ orm, dataDir: config().data_dir, ...target }),
    });
    bridge.reconcile();
    log('image_service_started', { image_dir: service.imageDir, enabled: bridge.enabled() });
    return imageGenerationService({ service, bridge, secrets });
  } catch (error) {
    // The worker already runs; without a service nobody else would stop it.
    await service.stop();
    throw error;
  }
}

/** What running image generation contributes to the process. */
export function imageGenerationService({ service, bridge, secrets }: ImageGeneration): PluginService {
  return {
    enabledFor: bridge.enabledFor,
    capabilities: (scope) => imageCapabilities(scope, bridge),
    simulate: simulateImageTools(bridge),
    panel: imagePanel({ service, bridge }),
    pictures: (generationId, conversationId) => generatedPictures(bridge, generationId, conversationId),
    prepareConfig: (candidate) => prepareImageConfig(service, candidate, secrets),
    stop: async () => {
      // Results that land during the drain keep their tasks waiting; the next
      // start reconciles them, when a Conversation can be told again.
      bridge.stop();
      await service.stop();
    },
  };
}

export function imageCapabilities(
  scope: ServiceInvocationScope,
  bridge: ImageToolBridge,
): readonly ExecutableCapability[] {
  return [
    capability(createImageGenerateTool(scope, bridge), true),
    capability(createListImageModelsTool(scope, bridge), false),
    capability(createSearchImageAssetsTool(scope, bridge), false),
    capability(createSearchPromptAssetsTool(scope, bridge), false),
  ];
}

/** A missing (or stripped) image section is a valid target state, not an error: it switches generation off. */
export async function prepareImageConfig(
  service: ImageService,
  candidate: RawConfig,
  secrets: ImageGeneration['secrets'],
): Promise<PreparedConfig> {
  const snapshot = await service.prepareConfig(candidate, secrets);
  return {
    version: snapshot?.version ?? DISABLED_VERSION,
    publish: () => service.publishConfig(snapshot),
  };
}

/**
 * Authorization and the recorded facts only: the files are read, with their
 * real media type, when a send needs them.
 */
function generatedPictures(
  bridge: ImageBridge,
  generationId: string,
  conversationId: bigint,
): readonly GeneratedPictureRef[] | undefined {
  return bridge.sendableOutputs(generationId, conversationId)?.map((output) => {
    const info = bridge.assetInfo(output.asset_id);
    return {
      assetId: output.asset_id,
      fileName: output.file_name,
      mime: info.mime,
      width: info.width,
      height: info.height,
      byteSize: info.bytes,
      read: () => bridge.assetBytes(output.asset_id),
    };
  });
}
