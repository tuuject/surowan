import type { AgentTool } from '@earendil-works/pi-agent-core';
import { ToolError } from '../../../platform/tool-error.ts';
import { TOOL_IMAGE_REF_PREFIX } from '../../../platform/tool-images.ts';
import { finishToolCall, rejectToolCall, startToolCall } from '../../../store/store.ts';
import { memoBlobUri, SaveMemoImageInputSchema } from '../index.ts';
import { type MemoToolEnvironment, memoChatRemoved } from './shared.ts';

/**
 * Copies one image that is currently visible in this Conversation into a
 * Chat-owned blob. The reference itself expires with the Conversation Context,
 * so the bytes are copied now; the returned `pwblob://` URI is what the model
 * writes into a Memo detail.
 */
export function createSaveMemoImageTool(
  env: MemoToolEnvironment,
): AgentTool<typeof SaveMemoImageInputSchema, { blob_uri: string; mime: string; byte_size: number }> {
  return {
    name: 'save_memo_image',
    label: 'Save image to memory',
    description:
      "Copy one image from the current conversation into this Chat's memory storage and return a pwblob:// URI. Accepts an img_ image_ref visible in this Conversation Context (a Photo, image Document, or Sticker) or a toolimg_ image_ref shown in a retained tool-result image label (such as a member avatar from read_member_profile, an MCP image, or an image fetched by web_fetch). Use it when the user asks you to remember an image or the image is durable material for a Memo entry; then reference the returned URI in the Memo detail as Markdown, for example ![description](pwblob://...). The URI is Chat-scoped and grants access only inside this Chat. You MUST call this before the originating Context references expire; the stored copy survives.",
    parameters: SaveMemoImageInputSchema,
    executionMode: 'sequential',
    execute: async (toolCallId, input, signal) => {
      const argumentsJson = JSON.stringify(input);
      if (memoChatRemoved(env)) {
        rejectToolCall(
          env.store.orm,
          env.context.invocationId,
          toolCallId,
          'save_memo_image',
          argumentsJson,
          true,
          'chat_removed',
        );
        throw new ToolError('This Chat is no longer configured; memory writes are refused');
      }
      const toolRef = input.image_ref.startsWith(TOOL_IMAGE_REF_PREFIX);
      const mediaId = toolRef ? undefined : env.capabilities.resolveMedia(input.image_ref);
      const toolImage = toolRef ? env.resolveToolImage?.(input.image_ref) : undefined;
      if (mediaId === undefined && toolImage === undefined) {
        rejectToolCall(
          env.store.orm,
          env.context.invocationId,
          toolCallId,
          'save_memo_image',
          argumentsJson,
          true,
          toolRef ? 'image_tool_ref_unauthorized' : 'image_ref_not_authorized',
        );
        throw new ToolError(
          toolRef
            ? 'tool image reference is not visible in this conversation context'
            : 'image_ref is not visible in this conversation context',
        );
      }
      const toolId = startToolCall(
        env.store.orm,
        env.context.invocationId,
        toolCallId,
        'save_memo_image',
        argumentsJson,
        true,
      );
      const assertWritable = (): void => {
        signal?.throwIfAborted();
        if (memoChatRemoved(env)) {
          throw new ToolError('This Chat is no longer configured; memory writes are refused');
        }
      };
      try {
        assertWritable();
        const abort = signal ?? new AbortController().signal;
        let image: { readonly base64: string; readonly mime: string };
        if (toolImage !== undefined) {
          image = await toolImage.read(abort);
        } else if (mediaId !== undefined) {
          image = await env.prepareImage(mediaId, abort);
        } else {
          throw new ToolError('image_ref is not visible in this conversation context');
        }
        assertWritable();
        const { blob, created } = await env.blobs.ingest(env.context.internalChatId, {
          bytes: Buffer.from(image.base64, 'base64'),
          mime: image.mime,
          assertWritable,
        });
        const uri = memoBlobUri(blob.id);
        finishToolCall(env.store.orm, toolId, 'success', `blob_id=${blob.id} created=${created}`, null);
        return {
          content: [
            {
              type: 'text',
              text: `Saved image as ${uri} (${blob.mime}, ${blob.byteSize} bytes). Reference it in a Memo detail with Markdown, for example ![description](${uri}).`,
            },
          ],
          details: { blob_uri: uri, mime: blob.mime, byte_size: blob.byteSize },
        };
      } catch (error) {
        finishToolCall(env.store.orm, toolId, 'error', null, 'memo_blob_error');
        throw error;
      }
    },
  };
}
