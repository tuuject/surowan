import type { GenerationStatus } from '@surowan/image-service';
import type { ToolImageResolver } from '../../../capabilities/media/tool-images.ts';
import type { InvocationQuota } from '../../../store/long-tasks/quota.ts';

/** Shared constants of the bridge's submission and reconciliation halves. */

/**
 * Generations one invocation may have in progress at once. A settled
 * generation frees its slot, so a user revising a picture round after round
 * inside one long invocation never runs out; only a burst of parallel submits
 * is held back until a receipt arrives.
 */
export const IMAGE_INVOCATION_QUOTA: InvocationQuota = { max: 3, counts: 'waiting' };

export const RECEIPT_PROMPT_PREVIEW_LENGTH = 200;

/**
 * Looks up the tool images one Conversation still retains, as they stand now.
 * Every call starts a fresh look: history may have been evicted since the last.
 */
export type ToolImageAccess = (target: {
  readonly conversationId: bigint;
  readonly chatId: bigint;
}) => ToolImageResolver;

/**
 * One authorized image input of a submission. `media` is a conversation media
 * row resolved from an `img_` reference; `toolImage` is a Chat-owned local
 * tool-image asset resolved from a `toolimg_` reference.
 */
export type GenerationInputImage =
  | {
      readonly kind: 'media';
      readonly mediaId: bigint;
      /** Prepares the picture as generation input; only read when it was not converted before. */
      readonly read: (signal: AbortSignal) => Promise<{ readonly base64: string; readonly mime: string }>;
    }
  | { readonly kind: 'toolImage'; readonly assetId: string };

/** Receipt payload; snake_case matches the tool surface the model already sees. */
export interface SendableOutput {
  readonly asset_id: string;
  readonly file_name: string;
  readonly mime: string;
}

export interface GenerationDelivery {
  readonly generation_id: string;
  readonly status: GenerationStatus;
  readonly model_id: string;
  readonly prompt_preview: string;
  readonly outputs: readonly SendableOutput[];
  readonly error: string | null;
}
