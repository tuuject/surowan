import { postJson } from './core.ts';

/** Server limits, in characters (UTF-16 code units, what `maxLength` counts). */
export const MOUTHPIECE_INTENT_MAX_CHARS = 4_000;
export const MOUTHPIECE_MATERIAL_MAX_CHARS = 32_000;

export interface MouthpieceDraftRequest {
  /** What the operator means; the draft's stance and content. */
  readonly intent: string;
  /** What the draft answers. Omitted when the field is left empty. */
  readonly material?: string;
}

export interface MouthpieceDraft {
  readonly draft: string;
  readonly provider: string;
  readonly model: string;
  readonly duration_ms: number;
  readonly usage: {
    readonly input_tokens: number;
    readonly output_tokens: number;
    readonly cache_read_tokens: number;
    readonly cache_write_tokens: number;
    readonly total_tokens: number;
    readonly cost: number;
  };
}

/** One billed call to the global agent model. The draft is only returned: nothing is published or stored. */
export function draftMouthpiece(request: MouthpieceDraftRequest): Promise<MouthpieceDraft> {
  return postJson<MouthpieceDraft>('/mouthpiece/drafts', request);
}
