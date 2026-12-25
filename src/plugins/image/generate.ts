/** The `image_generate` capability: submit a generation intent to the image core. */
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { AppError, MAX_PROMPT_LENGTH, scanReferences } from '@surowan/image-service';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import type { ToolImageResolver } from '../../capabilities/media/tool-images.ts';
import { ToolError } from '../../platform/tool-error.ts';
import { TOOL_IMAGE_REF_PREFIX } from '../../platform/tool-images.ts';
import type { ServiceInvocationScope } from '../service.ts';
import type { ImageToolBridge } from './bridge/index.ts';
import type { GenerationInputImage } from './bridge/shared.ts';

const IMAGE_GENERATE_MAX_IN_PROGRESS = 3;

const IMAGE_PROMPT_MAX = 8000;

/** Library asset ids are UUIDs, exactly as `search_image_assets` returned them. */
const ASSET_ID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

export const ImageGenerateInputSchema = Type.Object(
  {
    prompt: Type.String({ minLength: 1, maxLength: IMAGE_PROMPT_MAX }),
    // Omit to use the only configured model; required once several exist.
    model_id: Type.Optional(Type.String({ pattern: '^[a-zA-Z0-9_-]{1,80}$' })),
    aspect_ratio: Type.Optional(
      Type.Union([
        Type.Literal('auto'),
        Type.Literal('1:1'),
        Type.Literal('2:3'),
        Type.Literal('3:2'),
        Type.Literal('4:3'),
        Type.Literal('3:4'),
        Type.Literal('16:9'),
        Type.Literal('9:16'),
      ]),
    ),
    resolution: Type.Optional(
      Type.Union([Type.Literal('auto'), Type.Literal('low'), Type.Literal('medium'), Type.Literal('high')]),
    ),
    output_size: Type.Optional(
      Type.Union([
        Type.Literal('auto'),
        Type.Literal('512'),
        Type.Literal('768'),
        Type.Literal('1K'),
        Type.Literal('1.5K'),
        Type.Literal('2K'),
        Type.Literal('4K'),
      ]),
    ),
    output_count: Type.Optional(Type.Number({ minimum: 1, maximum: 4 })),
    // img_… media refs or toolimg_… tool-image refs from this conversation only; never guess ids.
    input_image_refs: Type.Optional(Type.Array(Type.String({ minLength: 4, maxLength: 80 }), { maxItems: 16 })),
    // Asset-library ids from search_image_assets; never invent or paste other ids.
    library_image_refs: Type.Optional(Type.Array(Type.String({ pattern: ASSET_ID_PATTERN }), { maxItems: 16 })),
    extended_data: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: false },
);

const inputValidator = Compile(ImageGenerateInputSchema);

export function createImageGenerateTool(
  scope: ServiceInvocationScope,
  bridge: ImageToolBridge,
): AgentTool<typeof ImageGenerateInputSchema, ImageGenerateDetails> {
  /** Reads one conversation picture as generation input, under the host's own authorization. */
  const readInput = async (ref: string, signal: AbortSignal) => {
    const image = await scope.readImage?.(ref, signal);
    if (image === undefined) {
      throw new ToolError(`input image reference ${ref} cannot be read`);
    }
    return image;
  };
  return {
    name: 'image_generate',
    label: 'Generate image',
    description: `Submit an image generation request for this conversation. Use when the user asks for a picture, an illustration, or an image edit of media they shared. You MUST first call list_image_models to discover available ids, capabilities and administrator guidance. Choose the best fit for the request and write prompt (1-${IMAGE_PROMPT_MAX} chars) in the recommended style of that model; you SHOULD NOT copy the notes verbatim. Set model_id to the chosen id; it MAY be omitted only when exactly one model is configured. If a model is unavailable, refresh the directory; you MUST NOT silently fall back to a different model. aspect_ratio and resolution are coarse intent classes, and resolution is quality only; output_size is the separate output resolution tier, which you SHOULD omit (auto) unless the user asks for a size or the request clearly needs one, and you MUST use only values the chosen model lists in capabilities.outputSizes from list_image_models (a model without sizeControl, or with none, accepts only auto). extended_data is provider-specific and rarely needed. Reference images come from two fields: input_image_refs takes img_ references visible in this conversation (from read_image or media the user shared) or toolimg_ references shown in retained tool-result image labels (such as a member avatar from read_member_profile, an MCP image, or an image fetched by web_fetch); library_image_refs takes asset ids returned by search_image_assets. Every id MUST be one you obtained in this conversation or from search_image_assets, never arbitrary, invented or foreign ids; a toolimg_ reference works only while its tool result remains in this conversation's retained history and the image belongs to this Chat, and demoted or archived library assets are rejected. You MAY also place a library asset inline in the prompt as {{image:<asset id>}}; every inline reference is rendered to the image model as the ordered label 图 N (first reference is 图 1), so write the sentence around it naturally. To insert a reusable prompt template, find it with search_prompt_assets and use {{prompt:<id>}} in prompt; it expands to the full body in place. The expanded prompt may contain at most ${MAX_PROMPT_LENGTH} characters. The call returns immediately with a generation id; the result arrives later as a task completion receipt. At most 3 generations submitted in this invocation MAY be in progress at once; each frees its slot when it settles, so revising a picture one round after another never runs out. After submitting, you MAY tell the user briefly that the request is running; when the receipt arrives, use send kind:image to deliver the pictures or explain the error.`,
    parameters: ImageGenerateInputSchema,
    executionMode: 'sequential',
    execute: async (toolCallId, input, signal) => {
      const argumentsJson = JSON.stringify(input);
      if (!inputValidator.Check(input)) {
        scope.audit.reject(toolCallId, 'image_generate', argumentsJson, true, 'image_generate_input_invalid');
        throw new ToolError('image_generate input is invalid');
      }
      if (!bridge.enabledFor(scope.context.conversationId)) {
        scope.audit.reject(toolCallId, 'image_generate', argumentsJson, true, 'image_generation_disabled');
        throw new ToolError('image generation is not enabled');
      }
      const inputImages: GenerationInputImage[] = [];
      // One resolver per call: it reads the retained history once for all references.
      let toolImages: ToolImageResolver | undefined;
      for (const ref of input.input_image_refs ?? []) {
        if (ref.startsWith(TOOL_IMAGE_REF_PREFIX)) {
          toolImages ??= bridge.toolImages({
            conversationId: scope.context.conversationId,
            chatId: scope.context.internalChatId,
          });
          const resolved = toolImages.resolveRef(ref);
          if (resolved === undefined) {
            scope.audit.reject(toolCallId, 'image_generate', argumentsJson, true, 'image_tool_ref_unauthorized');
            throw new ToolError(`tool image reference ${ref} is not authorized in this conversation`);
          }
          inputImages.push({ kind: 'toolImage', assetId: resolved.reference.assetId });
          continue;
        }
        const mediaId = scope.resolveMedia?.(ref);
        if (mediaId === undefined) {
          scope.audit.reject(toolCallId, 'image_generate', argumentsJson, true, 'image_input_ref_unauthorized');
          throw new ToolError(`input image reference ${ref} is not authorized in this conversation`);
        }
        inputImages.push({ kind: 'media', mediaId, read: (abort) => readInput(ref, abort) });
      }
      // Library assets are global, so every use re-checks promotion here; the
      // submit path checks again for the race where an admin demoted or
      // archived the asset between the search and this call.
      const libraryAssetIds: string[] = [];
      for (const id of input.library_image_refs ?? []) {
        const assetId = id.toLowerCase();
        if (bridge.agentAsset(assetId) === null) {
          scope.audit.reject(toolCallId, 'image_generate', argumentsJson, true, 'image_asset_unauthorized');
          throw new ToolError(`library image asset ${assetId} is not available to the agent`);
        }
        libraryAssetIds.push(assetId);
      }
      let inlineReferences: ReturnType<typeof scanReferences> = [];
      try {
        inlineReferences = scanReferences(input.prompt);
      } catch {
        // Malformed reference syntax: the submission resolve refuses it with
        // its own error code, so the pre-check simply does not run.
      }
      for (const { kind, id } of inlineReferences) {
        const visible = kind === 'image' ? bridge.agentAsset(id) !== null : bridge.isAgentPromptVisible(id);
        if (!visible) {
          scope.audit.reject(toolCallId, 'image_generate', argumentsJson, true, `${kind}_asset_unauthorized`);
          throw new ToolError(`library ${kind} asset ${id} is not available to the agent`);
        }
      }
      const audit = scope.audit.start(toolCallId, 'image_generate', argumentsJson, true);
      try {
        const result = await bridge.submit(
          {
            conversationId: scope.context.conversationId,
            chatId: scope.context.internalChatId,
            tasks: scope.tasks,
            toolCallId,
            authoredPrompt: input.prompt,
            modelId: input.model_id,
            aspectRatio: input.aspect_ratio,
            resolution: input.resolution,
            outputSize: input.output_size,
            outputCount: input.output_count,
            inputImages,
            libraryAssetIds,
            extendedData: input.extended_data,
          },
          signal,
        );
        audit.succeed(`generation_id=${result.generationId} model=${result.modelId} replayed=${result.replayed}`);
        return {
          content: [
            {
              type: 'text',
              text: result.replayed
                ? `Generation ${result.generationId} was already submitted (replayed, not re-billed); its receipt is still pending.`
                : `Generation ${result.generationId} submitted on model ${result.modelId} (${result.outputCount} output(s)). The result arrives as a completion receipt; do not claim the image exists before then.`,
            },
          ],
          details: {
            generation_id: result.generationId,
            model_id: result.modelId,
            output_count: result.outputCount,
            replayed: result.replayed,
          },
        };
      } catch (error) {
        const quota = error instanceof Error && error.name === 'TaskQuotaError';
        const inputCode =
          error instanceof Error &&
          'code' in error &&
          (error.code === 'image_asset_unauthorized' ||
            error.code === 'image_tool_ref_unauthorized' ||
            error.code === 'prompt_asset_unauthorized' ||
            error.code === 'prompt_too_long')
            ? error.code
            : null;
        audit.fail(inputCode ?? (quota ? 'image_generate_quota_exceeded' : 'image_generate_error'));
        if (quota) {
          throw new ToolError(
            `${IMAGE_GENERATE_MAX_IN_PROGRESS} image generations from this invocation are still in progress. This is a limit on parallel work, not a used-up quota, and it frees as soon as one of them settles. Nothing was submitted or queued for this request: finish this turn, and when a completion receipt arrives, call image_generate again for it yourself. You MAY tell the user it will follow once a current picture finishes; you MUST NOT say the quota is used up or that image generation is unavailable.`,
          );
        }
        if (error instanceof AppError) {
          throw new ToolError(error.message);
        }
        throw error;
      }
    },
  };
}

export interface ImageGenerateDetails {
  generation_id: string;
  model_id: string;
  output_count: number;
  replayed: boolean;
}
