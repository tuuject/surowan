import { readFile } from 'node:fs/promises';
import type { Api, ImageContent, Message, Model, TextContent } from '@earendil-works/pi-ai';
import { sql } from 'drizzle-orm';
import { ToolError } from '../../platform/tool-error.ts';
import {
  parseToolImageRef,
  type ToolImageReference,
  toolImageMarker,
  toolImageRef,
  toolImageReferences,
} from '../../platform/tool-images.ts';
import type { Orm } from '../../store/store.ts';
import { MAX_DOWNLOAD_BYTES } from './image.ts';
import { type LocalAsset, localImageAssets } from './local-assets.ts';

export function toolImageLabel(toolName: string, callId: string, index: number, ref?: string): string {
  const reference = ref === undefined ? '' : `; image_ref: ${ref}`;
  return `Tool result image ${index + 1} from ${toolName} (tool_call_id: ${callId}${reference})`;
}

function retainedToolResultRows(orm: Orm, conversationId: bigint): { payload_json: string }[] {
  return orm.all<{ payload_json: string }>(sql`
    SELECT cm.payload_json FROM context_messages cm
    JOIN conversation_contexts cc ON cc.id = cm.context_id
    WHERE cc.conversation_id = ${conversationId} AND cm.seq >= cc.head_seq
      AND cm.evicted_at IS NULL AND cm.role = 'toolResult'`);
}

/** Read the retained authorization boundary once per request, including on cache hits. */
function authorizedToolImages(orm: Orm, conversationId: bigint): Map<string, readonly ToolImageReference[]> {
  const calls = new Map<string, readonly ToolImageReference[]>();
  for (const row of retainedToolResultRows(orm, conversationId)) {
    const parsed: { toolCallId?: unknown; details?: unknown } = JSON.parse(row.payload_json);
    if (typeof parsed.toolCallId === 'string' && !calls.has(parsed.toolCallId)) {
      calls.set(parsed.toolCallId, toolImageReferences(parsed.details));
    }
  }
  return calls;
}

/**
 * Indexes every tool-image reference by asset id across all retained toolResult
 * rows. Unlike `authorizedToolImages`, later rows sharing a toolCallId are kept:
 * each row is an independent runtime-minted result.
 */
function retainedToolImageIndex(orm: Orm, conversationId: bigint): Map<string, ToolImageReference> {
  const index = new Map<string, ToolImageReference>();
  for (const row of retainedToolResultRows(orm, conversationId)) {
    const parsed: { details?: unknown } = JSON.parse(row.payload_json);
    for (const reference of toolImageReferences(parsed.details)) {
      if (!index.has(reference.assetId)) {
        index.set(reference.assetId, reference);
      }
    }
  }
  return index;
}

export interface ResolvedToolImage {
  readonly reference: ToolImageReference;
  readonly asset: LocalAsset;
}

export interface ToolImageResolver {
  resolveRef(ref: string): ResolvedToolImage | undefined;
  resolveAsset(assetId: string): ResolvedToolImage | undefined;
  authorizeAsset(assetId: string): boolean;
}

/**
 * Resolves model-visible `toolimg_` references against this Conversation's
 * retained canonical history and this Chat's local assets. The retained-history
 * scan is performed lazily once per resolver, so one tool call can check all
 * its references with a single pass.
 */
export function createToolImageResolver(options: {
  readonly orm: Orm;
  readonly dataDir: string;
  readonly conversationId: bigint;
  readonly chatId: bigint;
}): ToolImageResolver {
  const assets = localImageAssets(options.orm, options.dataDir);
  let index: Map<string, ToolImageReference> | undefined;
  const references = (): Map<string, ToolImageReference> => {
    index ??= retainedToolImageIndex(options.orm, options.conversationId);
    return index;
  };
  const resolveAsset = (assetId: string): ResolvedToolImage | undefined => {
    if (!/^[a-f0-9]{32}$/.test(assetId)) {
      return undefined;
    }
    const reference = references().get(assetId);
    if (reference === undefined) {
      return undefined;
    }
    const asset = assets.assetFor(options.chatId, assetId);
    if (
      asset === null ||
      asset.mime !== reference.mimeType ||
      asset.byteSize !== reference.byteSize ||
      asset.width !== reference.width ||
      asset.height !== reference.height
    ) {
      return undefined;
    }
    return { reference, asset };
  };
  return {
    resolveRef: (ref) => {
      const assetId = parseToolImageRef(ref);
      return assetId === undefined ? undefined : resolveAsset(assetId);
    },
    resolveAsset,
    authorizeAsset: (assetId) => resolveAsset(assetId) !== undefined,
  };
}

/** Reads one Chat-owned local tool-image asset as base64 input. */
export async function readLocalToolImageAsBase64(
  asset: LocalAsset,
  signal: AbortSignal,
): Promise<{ readonly base64: string; readonly mime: string }> {
  signal.throwIfAborted();
  let bytes: Buffer;
  try {
    bytes = await readFile(asset.path, { signal });
  } catch {
    signal.throwIfAborted();
    throw new ToolError('Tool image is unavailable');
  }
  signal.throwIfAborted();
  if (bytes.byteLength !== asset.byteSize) {
    throw new ToolError('Tool image is unavailable');
  }
  return { base64: bytes.toString('base64'), mime: asset.mime };
}

/** Reads an already authorized tool image as base64 input. */
export async function readToolImageAsBase64(
  resolved: ResolvedToolImage,
  signal: AbortSignal,
): Promise<{ readonly base64: string; readonly mime: string }> {
  return await readLocalToolImageAsBase64(resolved.asset, signal);
}

/** Request-only projection: cached and persisted histories never hold image bytes. */
export async function loadToolImages(
  messages: readonly Message[],
  options: {
    orm: Orm;
    dataDir: string;
    conversationId: bigint;
    chatId: bigint;
    model: Model<Api>;
    signal: AbortSignal;
    onUnavailable?: (notice: string) => void;
  },
): Promise<Message[]> {
  const assets = localImageAssets(options.orm, options.dataDir);
  let remaining = MAX_DOWNLOAD_BYTES;
  let remainingImages = options.model.inputLimits?.images?.maxPerRequest ?? Number.POSITIVE_INFINITY;
  const maxPerMessage = options.model.inputLimits?.images?.maxPerMessage ?? Number.POSITIVE_INFINITY;
  // Mirror Pi's provider grouping: Responses and Gemini <3 use separate image outputs;
  // Completions, Anthropic and multimodal Gemini merge consecutive tool images.
  const geminiVersion = /^gemini(?:-live)?-(\d+)/i.exec(options.model.id)?.[1];
  const mergeToolImages =
    options.model.api === 'openai-completions' ||
    options.model.api === 'anthropic-messages' ||
    (options.model.api === 'google-generative-ai' && (geminiVersion === undefined || Number(geminiVersion) >= 3));
  // Reserve every image already present before choosing which references to restore.
  let budget = { remaining: maxPerMessage };
  let previousRole: Message['role'] | undefined;
  const entries = messages.map((message, position) => {
    if (!(mergeToolImages && message.role === 'toolResult' && previousRole === 'toolResult')) {
      budget = { remaining: maxPerMessage };
    }
    previousRole = message.role;
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block.type === 'image') {
          remaining -= Buffer.byteLength(block.data, 'base64');
          remainingImages -= 1;
          budget.remaining -= 1;
        }
      }
    }
    return { message, position, budget };
  });
  const calls = messages.some(
    (message) => message.role === 'toolResult' && toolImageReferences(message.details).length > 0,
  )
    ? authorizedToolImages(options.orm, options.conversationId)
    : new Map<string, readonly ToolImageReference[]>();
  // Prefer new results if a long retained history exceeds the existing media byte budget.
  const projected = [...messages];
  for (const { message, position, budget } of entries.toReversed()) {
    if (message.role !== 'toolResult') {
      continue;
    }
    const references = toolImageReferences(message.details);
    if (references.length === 0) {
      continue;
    }
    const authorized = calls.get(message.toolCallId) ?? [];
    const content: (TextContent | ImageContent)[] = [];
    const byPosition = new Map(references.map((image, index) => [image.contentIndex, { image, index }]));
    for (const [index, block] of message.content.entries()) {
      const referenced = byPosition.get(index);
      if (referenced === undefined) {
        content.push(block);
        continue;
      }
      options.signal.throwIfAborted();
      const { image, index: imageIndex } = referenced;
      let reason: string | undefined;
      if (!options.model.input.includes('image')) {
        reason = `model ${options.model.provider}/${options.model.id} does not support image input`;
      } else if (
        block.type !== 'text' ||
        block.text !== toolImageMarker(image.assetId) ||
        !authorized.some((item) => item.assetId === image.assetId && item.contentIndex === image.contentIndex)
      ) {
        reason = 'image_not_authorized';
      } else if (image.byteSize > remaining || remainingImages <= 0 || budget.remaining <= 0) {
        reason = 'image_request_budget_exceeded';
      }
      const asset = reason === undefined ? assets.assetFor(options.chatId, image.assetId) : null;
      if (
        reason === undefined &&
        (asset === null || asset.byteSize !== image.byteSize || asset.mime !== image.mimeType)
      ) {
        reason = 'image_missing';
      }
      if (reason === undefined && asset !== null) {
        try {
          const bytes = await readFile(asset.path, { signal: options.signal });
          if (bytes.byteLength !== asset.byteSize) {
            throw new Error('Image size changed');
          }
          remaining -= bytes.byteLength;
          remainingImages -= 1;
          budget.remaining -= 1;
          content.push(
            {
              type: 'text',
              text: toolImageLabel(message.toolName, message.toolCallId, imageIndex, toolImageRef(image.assetId)),
            },
            { type: 'image', data: bytes.toString('base64'), mimeType: asset.mime },
          );
          continue;
        } catch {
          options.signal.throwIfAborted();
          reason = 'image_missing';
        }
      }
      const showRef = reason !== 'image_not_authorized' && reason !== 'image_missing';
      const label = toolImageLabel(
        message.toolName,
        message.toolCallId,
        imageIndex,
        showRef ? toolImageRef(image.assetId) : undefined,
      );
      options.onUnavailable?.(`${label}: ${reason}; no pixels sent to the model.`);
      content.push({
        type: 'text',
        text: `[${label}: ${reason}; no pixels sent to the model. Do not infer visual details or repeat tool side effects.]`,
      });
    }
    projected[position] = { ...message, content };
  }
  return projected;
}

/** Whether text is exactly a label loadToolImages generated for this tool call. */
export function isToolImageLabel(text: string, toolName: string, callId: string): boolean {
  const prefix = 'Tool result image ';
  if (!text.startsWith(prefix) || !text.endsWith(')')) {
    return false;
  }
  const rest = text.slice(prefix.length);
  const separator = rest.indexOf(' from ');
  if (separator <= 0 || !/^[1-9]\d*$/.test(rest.slice(0, separator))) {
    return false;
  }
  const fixed = ` from ${toolName} (tool_call_id: ${callId}`;
  if (!rest.startsWith(fixed, separator)) {
    return false;
  }
  const tail = rest.slice(separator + fixed.length, -1);
  return tail === '' || /^; image_ref: toolimg_[a-f0-9]{32}$/.test(tail);
}

/** Completions cannot carry tool images: mirror Pi's user projection with call labels. */
export function projectCompletionsToolImages(messages: readonly Message[]): Message[] {
  const projected: Message[] = [];
  let images: (TextContent | ImageContent)[] = [];
  let timestamp = 0;
  const flush = () => {
    if (images.length > 0) {
      projected.push({ role: 'user', content: images, timestamp });
    }
    images = [];
  };
  for (const message of messages) {
    if (message.role !== 'toolResult') {
      flush();
      projected.push(message);
      continue;
    }
    let imageIndex = 0;
    let previous: (typeof message.content)[number] | undefined;
    for (const block of message.content) {
      if (block.type === 'image') {
        const label =
          previous?.type === 'text' && isToolImageLabel(previous.text, message.toolName, message.toolCallId)
            ? previous.text
            : toolImageLabel(message.toolName, message.toolCallId, imageIndex);
        images.push({ type: 'text', text: label }, block);
        imageIndex += 1;
      }
      previous = block;
    }
    timestamp = message.timestamp;
    projected.push({ ...message, content: message.content.filter((block) => block.type !== 'image') });
  }
  flush();
  return projected;
}
