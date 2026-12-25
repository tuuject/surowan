import { type AssistantMessage, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import Type, { type Static } from 'typebox';
import Compile from 'typebox/compile';

import { completeAgentSettings, resolveAgentSettings } from '../../platform/config/resolve.ts';
import {
  composeMouthpiecePrompt,
  MOUTHPIECE_INTENT_MAX_CHARS,
  MOUTHPIECE_MATERIAL_MAX_CHARS,
  type MouthpieceInput,
  renderMouthpieceRequest,
} from '../../platform/mouthpiece.ts';
import type { RuntimeConfiguration } from '../../platform/runtime-config.ts';
import type { SecretStore } from '../../platform/secrets.ts';
import { toolModelReasoningOption } from '../../platform/tool-model.ts';
import { recordModelCallCharge } from '../../store/cost-ledger.ts';
import { modelCalls } from '../../store/schema/index.ts';
import { meteredTokens } from '../../store/sleep.ts';
import type { BusinessStore } from '../../store/store.ts';
import { AdminQueryError, UPSTREAM_FAILURE_STATUS } from '../../store/admin-query/common.ts';

/**
 * A reasoning agent model spends part of this on thinking before the draft, so
 * the cap is well above any message a person would post, yet still bounds what
 * one click can bill.
 */
const MAX_OUTPUT_TOKENS = 8_192;
/** The agent model at its configured thinking level is slower than a health probe. */
export const MOUTHPIECE_TIMEOUT_MS = 120_000;
const MAX_DETAIL_CHARS = 4_096;
/**
 * `\uXXXX` spends six bytes on one character, so the largest legal body is six
 * times the two text limits, plus room for the field names.
 */
export const MOUTHPIECE_BODY_MAX_BYTES = (MOUTHPIECE_INTENT_MAX_CHARS + MOUTHPIECE_MATERIAL_MAX_CHARS) * 6 + 8_192;

const DraftBodySchema = Type.Object(
  {
    intent: Type.String(),
    material: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
const draftBodyValidator = Compile(DraftBodySchema);

type DraftBody = Static<typeof DraftBodySchema>;

/** How a draft can fail once a model call has started; also the audited `error_code`. */
type DraftFailure =
  | 'mouthpiece_model_error'
  | 'mouthpiece_truncated'
  | 'mouthpiece_unfinished'
  | 'mouthpiece_empty_output'
  | 'mouthpiece_timeout'
  | 'mouthpiece_aborted';

const FAILURE_STATUS: Record<DraftFailure, number> = {
  mouthpiece_model_error: UPSTREAM_FAILURE_STATUS,
  mouthpiece_truncated: UPSTREAM_FAILURE_STATUS,
  mouthpiece_unfinished: UPSTREAM_FAILURE_STATUS,
  mouthpiece_empty_output: UPSTREAM_FAILURE_STATUS,
  mouthpiece_timeout: UPSTREAM_FAILURE_STATUS,
  mouthpiece_aborted: 503,
};

export interface MouthpieceDraft {
  readonly draft: string;
  readonly provider: string;
  readonly model: string;
  readonly duration_ms: number;
  /** The same token and cost fields an Invocation's model call reports. */
  readonly usage: {
    readonly input_tokens: number;
    readonly output_tokens: number;
    readonly cache_read_tokens: number;
    readonly cache_write_tokens: number;
    readonly total_tokens: number;
    readonly cost: number;
  };
}

export interface MouthpieceDependencies {
  readonly store: BusinessStore;
  /** The configuration generation and model registry the draft runs against. */
  readonly snapshot: RuntimeConfiguration;
  readonly secrets: SecretStore | undefined;
}

/**
 * Validates a draft request. The intent is trimmed and measured afterwards, so
 * surrounding whitespace neither counts against the limit nor buys extra room;
 * the reference is kept as written. Lengths are UTF-16 code units, the unit a
 * `<textarea maxlength>` counts in.
 */
export function parseDraftBody(body: unknown): MouthpieceInput {
  if (!draftBodyValidator.Check(body)) {
    throw new AdminQueryError('invalid_body', 'Expected only intent and an optional material, both strings');
  }
  const { intent: rawIntent, material }: DraftBody = body;
  const intent = rawIntent.trim();
  if (intent.length === 0 || intent.length > MOUTHPIECE_INTENT_MAX_CHARS) {
    throw new AdminQueryError(
      'invalid_body',
      `intent must be 1 to ${MOUTHPIECE_INTENT_MAX_CHARS} characters after trimming`,
    );
  }
  if (material !== undefined && material.length > MOUTHPIECE_MATERIAL_MAX_CHARS) {
    throw new AdminQueryError('invalid_body', `material must be at most ${MOUTHPIECE_MATERIAL_MAX_CHARS} characters`);
  }
  return { intent, ...(material === undefined ? {} : { material }) };
}

/**
 * Writes one draft with the global agent model: the model and thinking level a
 * Chat without overrides runs on, so the draft sounds like the bot does.
 *
 * The call is a single tool-less completion on the running model registry. It
 * is audited as one `model_calls` row with role `mouthpiece` and no Invocation;
 * the intent, the reference and the draft are never stored, and nothing is
 * charged to a Chat's daily budget. Failures after the call started reject
 * with an `AdminQueryError` whose code is also the row's `error_code`.
 */
export async function draftMouthpiece(
  dependencies: MouthpieceDependencies,
  input: MouthpieceInput,
  signal: AbortSignal,
): Promise<MouthpieceDraft> {
  const { store, snapshot, secrets } = dependencies;
  const config = snapshot.config;
  // The global triple only: a Chat's override must not decide a draft that
  // belongs to no Chat.
  const settings = completeAgentSettings(resolveAgentSettings(config));
  if (settings === undefined) {
    throw new AdminQueryError('agent_unconfigured', 'No complete global agent model is configured', 409);
  }
  const { provider, model: modelId, thinking_level: thinkingLevel } = settings;
  const model = snapshot.models.getModel(provider, modelId);
  if (model === undefined) {
    throw new AdminQueryError(
      'agent_model_unavailable',
      `Agent model ${provider}/${modelId} is not registered in the running process`,
      409,
    );
  }
  if (!model.input.includes('text')) {
    throw new AdminQueryError(
      'agent_model_unavailable',
      `Agent model ${provider}/${modelId} does not accept text input`,
      409,
    );
  }
  if (!getSupportedThinkingLevels(model).includes(thinkingLevel)) {
    throw new AdminQueryError(
      'agent_model_unavailable',
      `Agent model ${provider}/${modelId} does not support thinking level ${thinkingLevel}`,
      409,
    );
  }
  const systemPrompt = composeMouthpiecePrompt(config, { provider, model: modelId });
  const userPrompt = renderMouthpieceRequest(input);
  const redact = (text: string): string => (secrets === undefined ? text : secrets.redact(text));
  const detail = (text: string): string => redact(text).slice(0, MAX_DETAIL_CHARS);

  const startedAt = performance.now();
  const elapsed = (): number => Math.max(0, Math.round(performance.now() - startedAt));
  const call = store.orm
    .insert(modelCalls)
    .values({
      role: 'mouthpiece',
      provider,
      model: modelId,
      attempt: 1n,
      state: 'pending',
      toolsJson: '[]',
      createdAt: new Date().toISOString(),
    })
    .returning({ id: modelCalls.id })
    .get();
  if (call === undefined) {
    throw new Error('model_calls insert returned no row');
  }
  const timeout = new AbortController();
  const timer = setTimeout(
    () => timeout.abort(new Error(`Mouthpiece draft timed out after ${MOUTHPIECE_TIMEOUT_MS / 1_000} seconds`)),
    MOUTHPIECE_TIMEOUT_MS,
  );
  const combined = AbortSignal.any([signal, timeout.signal]);
  // An adapter may ignore the signal; racing it keeps the request and the audit
  // row from waiting on a call that will never settle.
  const cancelled = Promise.withResolvers<never>();
  const onAbort = (): void => cancelled.reject(combined.reason);
  combined.addEventListener('abort', onAbort, { once: true });
  const reasoning = toolModelReasoningOption(thinkingLevel);

  let response: AssistantMessage | undefined;
  let failure: { readonly code: DraftFailure; readonly message: string } | undefined;
  let draft = '';
  try {
    combined.throwIfAborted();
    response = await Promise.race([
      snapshot.models.completeSimple(
        model,
        { systemPrompt, messages: [{ role: 'user', content: userPrompt, timestamp: Date.now() }] },
        {
          signal: combined,
          timeoutMs: MOUTHPIECE_TIMEOUT_MS,
          maxTokens: Math.min(MAX_OUTPUT_TOKENS, model.maxTokens),
          maxRetries: 0,
          maxRetryDelayMs: 0,
          cacheRetention: 'none',
          ...(reasoning === undefined ? {} : { reasoning }),
        },
      ),
      cancelled.promise,
    ]);
    const text = response.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
    const stopReason = response.stopReason;
    if (combined.aborted) {
      // The adapter settled with its own aborted message instead of throwing.
      failure = abortFailure(timeout.signal, combined, detail);
    } else if (stopReason === 'error') {
      failure = {
        code: 'mouthpiece_model_error',
        message: detail(response.errorMessage ?? 'The model reported an error'),
      };
    } else if (stopReason === 'length') {
      failure = { code: 'mouthpiece_truncated', message: 'The model ran out of output tokens before finishing' };
    } else if (stopReason !== 'stop' || response.content.some((part) => part.type === 'toolCall')) {
      // Only a plain `stop` carries a finished draft; a tool request, a
      // deferred handle or an adapter-side abort is not text to publish.
      failure = {
        code: 'mouthpiece_unfinished',
        message: detail(response.errorMessage ?? `The model did not finish normally (${stopReason})`),
      };
    } else if (text.trim().length === 0) {
      failure = { code: 'mouthpiece_empty_output', message: 'The model returned an empty draft' };
    } else {
      draft = redact(text.trim());
    }
  } catch (cause) {
    failure = combined.aborted
      ? abortFailure(timeout.signal, combined, detail)
      : { code: 'mouthpiece_model_error', message: detail(cause instanceof Error ? cause.message : String(cause)) };
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', onAbort);
  }
  const durationMs = elapsed();
  // A failed call may still have been billed: its usage stays on the row.
  const usage = response?.usage;
  store.transaction(() => {
    store.orm
      .update(modelCalls)
      .set({
        state: failure === undefined ? 'success' : 'error',
        inputTokens: usage === undefined ? null : BigInt(usage.input),
        outputTokens: usage === undefined ? null : BigInt(usage.output),
        cacheReadTokens: usage === undefined ? null : BigInt(usage.cacheRead),
        cacheWriteTokens: usage === undefined ? null : BigInt(usage.cacheWrite),
        totalTokens: usage === undefined ? null : BigInt(usage.totalTokens),
        cost: usage?.cost.total ?? null,
        durationMs: BigInt(durationMs),
        errorCode: failure?.code ?? null,
        errorDetail: failure?.message ?? null,
        finishedAt: new Date().toISOString(),
      })
      .where(eq(modelCalls.id, call.id))
      .run();
    recordModelCallCharge(store.orm, call.id);
  });
  if (failure !== undefined) {
    throw new AdminQueryError(failure.code, failure.message, FAILURE_STATUS[failure.code]);
  }
  if (usage === undefined) {
    throw new Error('A finished mouthpiece draft has no usage');
  }
  return {
    draft,
    provider,
    model: modelId,
    duration_ms: durationMs,
    usage: {
      input_tokens: usage.input,
      output_tokens: usage.output,
      cache_read_tokens: usage.cacheRead,
      cache_write_tokens: usage.cacheWrite,
      total_tokens: Number(meteredTokens(usage)),
      cost: usage.cost.total,
    },
  };
}

/** Tells the draft's own timeout from a client disconnect or an Admin shutdown. */
function abortFailure(
  timeout: AbortSignal,
  combined: AbortSignal,
  detail: (text: string) => string,
): { readonly code: DraftFailure; readonly message: string } {
  const reason: unknown = combined.reason;
  return {
    // Whichever signal fired first owns the combined reason.
    code: timeout.aborted && reason === timeout.reason ? 'mouthpiece_timeout' : 'mouthpiece_aborted',
    message: detail(reason instanceof Error ? reason.message : String(reason)),
  };
}
