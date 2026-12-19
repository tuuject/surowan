import { expandPrompt, type GenerationActor, generationCreateSchema, scanReferences } from '@surowan/image-service';
import { eq } from 'drizzle-orm';
import type { GenerationInputImage } from '../../platform/image-input.ts';
import { ToolError } from '../../platform/tool-error.ts';
import type { LongTaskService } from '../../store/long-tasks/index.ts';
import { TaskQuotaError } from '../../store/long-tasks/quota.ts';
import { conversations } from '../../store/schema/index.ts';
import type { BusinessStore } from '../../store/store.ts';
import type { ImageCoreHandle } from './index.ts';
import { IMAGE_INVOCATION_QUOTA, RECEIPT_PROMPT_PREVIEW_LENGTH } from './shared.ts';

/**
 * The submission half of the image bridge: media-to-asset input translation,
 * the per-invocation in-progress quota, and the idempotent submit that creates the
 * generation row and its long task. Everything that would spend money is
 * refused before anything is created — including a second promotion check
 * taken after the input conversion awaits, immediately before the synchronous
 * create that owns the paid call.
 */

/** Hard cap on generation input images accepted from one tool call. */
const MAX_INPUT_REFS = 16;

export interface SubmitParams {
  readonly conversationId: bigint;
  /** Null outside a live invocation (tests, reconciliation): quota is skipped. */
  readonly invocationId: bigint | null;
  readonly toolCallId: string;
  readonly authoredPrompt: string;
  readonly modelId: string | undefined;
  readonly aspectRatio: string | undefined;
  readonly resolution: string | undefined;
  readonly outputSize: string | undefined;
  readonly outputCount: number | undefined;
  /**
   * Conversation-authorized image inputs resolved by the caller: media rows
   * from `img_` references and retained tool-image asset ids, in request order.
   */
  readonly inputImages: readonly GenerationInputImage[];
  /**
   * Library asset ids (`search_image_assets` results) used as reference images.
   * The assets are global, so promotion is re-checked here on every use: an id
   * that is not agent-visible or was archived since the search is refused
   * before anything is created or billed.
   */
  readonly libraryAssetIds: readonly string[];
  readonly extendedData: Record<string, unknown> | undefined;
}

export interface SubmitResult {
  readonly generationId: string;
  readonly replayed: boolean;
  readonly modelId: string;
  readonly outputCount: number;
}

/** Actor identity for agent-submitted generations; binds results to one conversation. */
export function agentActor(conversationId: bigint): GenerationActor {
  return {
    id: `agent:${conversationId.toString()}`,
    name: 'agent',
    source: 'agent',
    scopes: [],
    privileged: true,
  };
}

/** The tool audits this when an asset is unknown, private or archived at submission. */
export class AgentAssetUnavailableError extends ToolError {
  readonly code: 'image_asset_unauthorized' | 'prompt_asset_unauthorized';

  constructor(id: string, kind: 'image' | 'prompt') {
    super(`library ${kind} asset ${id} is not available to the agent`);
    this.name = 'AgentAssetUnavailableError';
    this.code = `${kind}_asset_unauthorized`;
  }
}

/** The tool audits this when a tool-image reference lost its authorization before submission. */
export class AgentToolImageUnavailableError extends ToolError {
  readonly code = 'image_tool_ref_unauthorized' as const;

  constructor() {
    super('tool image reference is not available in this conversation');
    this.name = 'AgentToolImageUnavailableError';
  }
}

function reachedLibraryAssets(authoredPrompt: string, libraryAssetIds: readonly string[]) {
  const images = new Set(libraryAssetIds);
  const prompts = new Set<string>();
  let references: ReturnType<typeof scanReferences>;
  try {
    references = scanReferences(authoredPrompt);
  } catch {
    // The core reports malformed reference syntax when it resolves the prompt.
    references = [];
  }
  for (const { kind, id } of references) {
    (kind === 'image' ? images : prompts).add(id);
  }
  return { images, prompts };
}

export interface SubmissionDeps {
  readonly core: ImageCoreHandle;
  readonly tasks: LongTaskService;
  /** Resolves a conversation's owning Chat; used to scope tool-image assets. */
  readonly store: BusinessStore;
  /** Whether the conversation may submit new generations (host opt-in included). */
  readonly enabledFor: (conversationId: bigint) => boolean;
  /** Prepares a stored media row (conversation media) as generation input. */
  readonly prepareInputImage: (
    mediaId: bigint,
    signal: AbortSignal,
  ) => Promise<{ readonly base64: string; readonly mime: string }>;
  /** Re-authorizes and reads one retained tool-image asset as generation input. */
  readonly prepareToolImage: (request: {
    readonly conversationId: bigint;
    readonly chatId: bigint;
    readonly assetId: string;
    readonly signal: AbortSignal;
  }) => Promise<{ readonly base64: string; readonly mime: string }>;
  /**
   * Synchronous final authorization for every tool-image input of one submit.
   * Unlike `prepareToolImage` it does not read bytes and is always called before
   * the synchronous create, even when the conversion cache was hit.
   */
  readonly authorizeToolImages: (request: {
    readonly conversationId: bigint;
    readonly chatId: bigint;
    readonly assetIds: readonly string[];
  }) => boolean;
}

export function createSubmission(deps: SubmissionDeps) {
  const { core, tasks, store, enabledFor, prepareInputImage, prepareToolImage, authorizeToolImages } = deps;
  // A media row re-used as input within this process resolves to the same
  // asset, so repeated generations do not copy the same source image again.
  const inputAssetCache = new Map<bigint, string>();
  const toolInputAssetCache = new Map<string, string>();

  function conversationChatId(conversationId: bigint): bigint {
    const row = store.orm
      .select({ chatId: conversations.chatId })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .get();
    if (row === undefined) {
      throw new ToolError('Conversation is not available');
    }
    return row.chatId;
  }

  /** Resolves one media row to a core input asset, reusing prior conversions. */
  async function inputAssetId(mediaId: bigint, signal: AbortSignal): Promise<string> {
    const cached = inputAssetCache.get(mediaId);
    if (cached !== undefined) {
      const existing = core.images.get(cached);
      if (existing !== null && existing.deletedAt === null) {
        return cached;
      }
      inputAssetCache.delete(mediaId);
    }
    const { base64, mime } = await prepareInputImage(mediaId, signal);
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
      throw new ToolError(`Media type ${mime} is not supported as generation input`);
    }
    const asset = await core.images.create({
      name: `输入图 media-${mediaId.toString()}`,
      base64,
      mime,
      description: '',
      category: '',
      source: 'upload',
    });
    inputAssetCache.set(mediaId, asset.id);
    return asset.id;
  }

  /** Resolves one retained tool image to a core asset, re-checking ownership and history. */
  async function toolInputAssetId(conversationId: bigint, chatId: bigint, assetId: string, signal: AbortSignal) {
    const key = `${chatId.toString()}:${assetId}`;
    const cached = toolInputAssetCache.get(key);
    if (cached !== undefined) {
      const existing = core.images.get(cached);
      if (existing !== null && existing.deletedAt === null) {
        return cached;
      }
      toolInputAssetCache.delete(key);
    }
    const { base64, mime } = await prepareToolImage({ conversationId, chatId, assetId, signal });
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
      throw new ToolError(`Media type ${mime} is not supported as generation input`);
    }
    const asset = await core.images.create({
      name: `输入图 tool-${assetId}`,
      base64,
      mime,
      description: '',
      category: '',
      source: 'upload',
    });
    toolInputAssetCache.set(key, asset.id);
    return asset.id;
  }

  function assertAgentAssets(assets: ReturnType<typeof reachedLibraryAssets>): void {
    for (const id of assets.images) {
      if (core.images.getAgentVisible(id) === null) {
        throw new AgentAssetUnavailableError(id, 'image');
      }
    }
    for (const id of assets.prompts) {
      if (!core.prompts.isAgentVisible(id)) {
        throw new AgentAssetUnavailableError(id, 'prompt');
      }
    }
  }

  async function submit(
    params: SubmitParams,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<SubmitResult> {
    // Everything that would spend money is refused before anything is created:
    // no generation row, no long task, no converted input asset, no file.
    if (!enabledFor(params.conversationId)) {
      throw new ToolError('image generation is disabled');
    }
    if (params.inputImages.length + params.libraryAssetIds.length > MAX_INPUT_REFS) {
      throw new ToolError(`at most ${MAX_INPUT_REFS} input images are accepted`);
    }
    const toolImageAssetIds = [
      ...new Set(params.inputImages.flatMap((input) => (input.kind === 'toolImage' ? [input.assetId] : []))),
    ];
    // The tool pre-checks promotion, but the assets are global and an admin may
    // archive or demote one between the search and this submit, so every
    // reached id is re-checked here: the fast refusal before any await.
    const assets = reachedLibraryAssets(params.authoredPrompt, params.libraryAssetIds);
    assertAgentAssets(assets);
    const actor = agentActor(params.conversationId);
    const idempotencyKey = `tool:${params.toolCallId}`;
    // A replay of an accepted call returns its generation without creating
    // anything, so only a new key is metered against the invocation's quota.
    // The task create re-checks inside its transaction, but this must be
    // decided before the core creates (and enqueues) a generation: an orphaned
    // generation would start a paid call even though the tool call was
    // refused. Tools of one invocation run sequentially, so between this check
    // and that create the in-progress count can only fall as rounds settle.
    const replay = core.generations.createKeyUsed(actor, idempotencyKey);
    if (
      params.invocationId !== null &&
      !replay &&
      tasks.atInvocationQuota('image', params.invocationId, IMAGE_INVOCATION_QUOTA)
    ) {
      throw new TaskQuotaError();
    }
    if (!replay && params.inputImages.length > 0) {
      // Reject an oversized expansion before materializing any conversation image. The core repeats the
      // check at create time because an admin can change a template while conversion awaits.
      expandPrompt(params.authoredPrompt, core.prompts);
    }
    const inputAssetIds: string[] = [];
    let chatId: bigint | undefined;
    for (const input of params.inputImages) {
      if (input.kind === 'media') {
        inputAssetIds.push(await inputAssetId(input.mediaId, signal));
      } else {
        chatId ??= conversationChatId(params.conversationId);
        inputAssetIds.push(await toolInputAssetId(params.conversationId, chatId, input.assetId, signal));
      }
    }
    // Preparing inputs awaits, and the switch may close meanwhile. Only a
    // generation created before it closed is accepted work; this one is not yet.
    if (inputAssetIds.length > 0 && !enabledFor(params.conversationId)) {
      throw new ToolError('image generation is disabled');
    }
    inputAssetIds.push(...params.libraryAssetIds);
    // The conversion awaits while an admin may demote or archive a promoted
    // asset; the early look above refuses fast, but this second look — taken
    // immediately before the synchronous create that owns the paid call — is
    // the gate that decides.
    assertAgentAssets(assets);
    // The conversion cache only reuses a core asset; it is never authorization.
    // Re-check every tool-image input against retained history and Chat
    // ownership right before the paid create, including cached ones.
    if (toolImageAssetIds.length > 0) {
      chatId ??= conversationChatId(params.conversationId);
      if (!authorizeToolImages({ conversationId: params.conversationId, chatId, assetIds: toolImageAssetIds })) {
        throw new AgentToolImageUnavailableError();
      }
    }
    signal.throwIfAborted();

    const parsed = generationCreateSchema.safeParse({
      authoredPrompt: params.authoredPrompt,
      modelId: params.modelId ?? singleModelId(),
      ...(params.aspectRatio === undefined ? {} : { aspectRatio: params.aspectRatio }),
      ...(params.resolution === undefined ? {} : { resolution: params.resolution }),
      ...(params.outputSize === undefined ? {} : { outputSize: params.outputSize }),
      ...(params.outputCount === undefined ? {} : { outputCount: params.outputCount }),
      inputImages: inputAssetIds,
      ...(params.extendedData === undefined ? {} : { extendedData: params.extendedData }),
    });
    if (!parsed.success) {
      throw new ToolError(parsed.error.message);
    }
    const { generation, replayed } = core.generations.create(parsed.data, actor, idempotencyKey);

    if (!replayed) {
      tasks.taskScope('image', params.conversationId, params.invocationId).create(
        {
          payload: {
            generation_id: generation.id,
            model_id: generation.snapshot.model.id,
            prompt_preview: generation.snapshot.authored.authoredPrompt.slice(0, RECEIPT_PROMPT_PREVIEW_LENGTH),
            output_count: generation.snapshot.authored.outputCount,
          },
          ...(params.invocationId === null ? {} : { invocationQuota: IMAGE_INVOCATION_QUOTA }),
        },
        new Date(),
      );
    }
    return {
      generationId: generation.id,
      replayed,
      modelId: generation.snapshot.model.id,
      outputCount: generation.snapshot.authored.outputCount,
    };
  }

  function singleModelId(): string {
    const snapshot = core.config.current();
    const models = snapshot.models;
    if (models.length !== 1) {
      throw new ToolError(
        models.length === 0
          ? 'no image models are configured'
          : `multiple image models are configured (${models.map((model) => model.id).join(', ')}); model_id is required`,
      );
    }
    return models[0]?.id ?? '';
  }

  return { submit };
}
