/**
 * Per-invocation tool wiring, shared by the composition root and by tests that
 * need the real thing.
 *
 * One environment assembles every tool an invocation may reach: the primitives
 * live in the runtime, everything else arrives through these factories. The
 * host profile decides what exists per host, the plugins decide what their
 * hosts mount, and the bridge decides per conversation whether an opt-in
 * capability (image generation) is on. Keeping that decision in one place is
 * what makes "the Playground never inherits Telegram-only tools" checkable.
 */
import { createDocumentTools } from '../../capabilities/document-tools.ts';
import { capability, type ExecutableCapability } from '../../capabilities/execute-tool.ts';
import type { McpManager } from '../../capabilities/mcp/index.ts';
import type { MediaService } from '../../capabilities/media/index.ts';
import { createToolImageResolver, readToolImageAsBase64 } from '../../capabilities/media/tool-images.ts';
import type { StickerService } from '../../capabilities/stickers/index.ts';
import type { MemoBlobStore } from '../../context/memo-pad/blobs.ts';
import { MEMO_WRITE_INPUT_MAX_BYTES } from '../../context/memo-pad/index.ts';
import type { MemoPadStore } from '../../context/memo-pad/store.ts';
import {
  createMemoWriteTools,
  createSaveMemoImageTool,
  type MemoToolEnvironment,
} from '../../context/memo-pad/tools/index.ts';
import type { ImageBridge } from '../../image/bridge/index.ts';
import type {
  AgentRuntimeOptions,
  CapabilityToolFactory,
  McpSkillSourceFactory,
  ToolFactory,
  ToolImageStore,
} from '../../orchestration/agent-runtime/types.ts';

import { resolveChatLanguage } from '../../platform/chat-language.ts';
import { resolveChatConfig } from '../../platform/config/index.ts';
import type { DocSpaces } from '../../platform/doc-spaces.ts';
import { hostExecutionProfile } from '../../platform/host-profile.ts';
import type { RuntimeConfigurationStore } from '../../platform/runtime-config.ts';
import type { SecretStore } from '../../platform/secrets.ts';
import type { SkillVisibilityTarget, SystemSkill } from '../../platform/system-resources.ts';
import type { LoadedPlugins } from '../../plugins/plugin.ts';
import type { LongTaskService } from '../../store/long-tasks/index.ts';
import type { BusinessStore } from '../../store/store.ts';

export interface HostToolingOptions {
  readonly store: BusinessStore;
  readonly configStore: RuntimeConfigurationStore;
  readonly plugins: LoadedPlugins;
  readonly media: MediaService;
  readonly memoPad: MemoPadStore;
  readonly memoBlobs: MemoBlobStore;
  /**
   * The sticker worker of the moment. Read per invocation because the index
   * follows the Telegram instance: it is absent while Telegram is stopped and a
   * connected instance makes it available without rebuilding the tool wiring.
   */
  readonly stickers?: () => StickerService | undefined;
  /** Absent when this process serves no MCP servers at all. */
  readonly mcp?: McpManager;
  readonly tasks: LongTaskService;
  /** Absent when this process ships no documentation spaces at all. */
  readonly docSpaces?: DocSpaces;
  /** Absent when the process runs without image generation. */
  readonly imageBridge?: ImageBridge;
  /** Resolves capability credentials (web search) at call time. */
  readonly secrets?: SecretStore;
  /** Stores pictures a plugin capability obtained (web_fetch images); absent without a local asset store. */
  readonly toolImageStore?: ToolImageStore;
}

export interface HostTooling {
  /** Runtime-internal capabilities, reachable through the `execute` primitive. */
  readonly capabilityTools: CapabilityToolFactory;
  /** Tools exposed directly, today the allowlisted MCP set. */
  readonly additionalTools: ToolFactory;
  /** The MCP skills `read` serves, resolved per invocation like the tools. */
  readonly mcpSkills: McpSkillSourceFactory;
  /** Whether one skill is part of one conversation's index. */
  readonly skillVisible: (skill: SystemSkill, target: SkillVisibilityTarget) => boolean;
}

export function createHostTooling(options: HostToolingOptions): HostTooling {
  const {
    store,
    configStore,
    plugins,
    media,
    memoPad,
    memoBlobs,
    stickers,
    mcp,
    tasks,
    docSpaces,
    imageBridge,
    secrets,
    toolImageStore,
  } = options;
  const skillVisible = (skill: SystemSkill, target: SkillVisibilityTarget): boolean => {
    if (hostExecutionProfile(target.hostKind).hiddenSkills.includes(skill.name)) {
      return false;
    }
    const hosts = plugins.skillHosts.get(skill.name);
    if (hosts !== undefined && !hosts.includes(target.hostKind)) {
      return false;
    }
    // A plugin whose availability depends on configuration hides its skills in
    // the same breath as its capabilities; the index is what the model reads.
    if (!plugins.skillAvailable(skill.name, configStore.current().config)) {
      return false;
    }
    return skill.name !== 'image-generation' || (imageBridge?.enabledFor(target.conversationId) ?? false);
  };
  const capabilityTools: CapabilityToolFactory = (context, deadline, capabilities, live) => {
    const profile = hostExecutionProfile(context.hostKind);
    const tools: ExecutableCapability[] = [];
    if (profile.mediaRead) {
      tools.push(capability(media.createReadImageTool(context, capabilities, deadline, memoBlobs), false));
    }
    const currentStickers = stickers?.();
    if (profile.stickers && currentStickers !== undefined) {
      tools.push(capability(currentStickers.createSearchTool(context, capabilities), false));
    }
    const dataDir = configStore.current().config.data_dir;
    const memoEnvironment: MemoToolEnvironment = {
      store,
      memoPad,
      blobs: memoBlobs,
      context,
      configStore,
      capabilities,
      prepareImage: (mediaId, signal) => media.prepareSceneImage(mediaId, signal),
      resolveToolImage: (ref) => {
        const resolved = createToolImageResolver({
          orm: store.orm,
          dataDir,
          conversationId: context.conversationId,
          chatId: context.internalChatId,
        }).resolveRef(ref);
        if (resolved === undefined) {
          return undefined;
        }
        return { read: (signal) => readToolImageAsBase64(resolved, signal) };
      },
    };
    tools.push(
      ...createMemoWriteTools(memoEnvironment).map((tool) =>
        capability(tool, true, tool.name === 'delete_memo' ? {} : { inputMaxBytes: MEMO_WRITE_INPUT_MAX_BYTES }),
      ),
    );
    tools.push(capability(createSaveMemoImageTool(memoEnvironment), true));
    if (docSpaces !== undefined) {
      tools.push(
        ...createDocumentTools({
          store,
          spaces: docSpaces,
          context,
          language: (invocationContext) =>
            resolveChatLanguage(
              resolveChatConfig(configStore.current().config, store.orm, invocationContext)?.language,
            ),
        }).map((tool) => capability(tool, false)),
      );
    }
    tools.push(
      ...plugins.capabilities(
        store,
        configStore.current().config,
        context,
        deadline,
        tasks,
        capabilities.resolveMedia,
        {
          readConfig: () => configStore.current().config,
          ...(secrets === undefined ? {} : { secrets }),
          ...(live?.steer === undefined ? {} : { steer: live.steer }),
          ...(toolImageStore === undefined ? {} : { storeToolImage: toolImageStore }),
        },
      ),
    );
    return tools;
  };
  const additionalTools: ToolFactory = (context, deadline, _capabilities, config) =>
    mcp === undefined || !hostExecutionProfile(context.hostKind).mcp
      ? []
      : [...mcp.createTools(context, deadline, config)];
  const mcpSkills: McpSkillSourceFactory = (context, config) =>
    mcp === undefined || !hostExecutionProfile(context.hostKind).mcp
      ? undefined
      : mcp.createSkillSource(context, config);
  return { capabilityTools, additionalTools, mcpSkills, skillVisible };
}

/**
 * The send pipeline's view of generated pictures: authorized by the
 * generation's owning conversation, read from the archive with their real
 * media type. Hosts that store the bytes themselves need the type; a wire host
 * re-derives it from the payload.
 */
export function imageDeliveryResolver(bridge: ImageBridge): NonNullable<AgentRuntimeOptions['imageGeneration']> {
  return {
    resolve: (generationId, conversationId) => {
      const outputs = bridge.sendableOutputs(generationId, conversationId);
      if (outputs === undefined) {
        return undefined;
      }
      // Authorization and the recorded facts only: the files are read when a send needs them.
      return outputs.map((output) => {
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
    },
  };
}
