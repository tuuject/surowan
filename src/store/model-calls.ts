import type { Usage } from '@earendil-works/pi-ai';
import { eq } from 'drizzle-orm';
import { recordModelCallCharge } from './cost-ledger.ts';
import { modelCalls } from './schema/index.ts';
import type { Orm } from './store.ts';

/**
 * The audit of one auxiliary ("tool" role) model call: a call a feature makes
 * on its own, outside any invocation's agent loop. The row is opened before the
 * provider is contacted and settled whatever happens, and settling books the
 * charge in the same transaction, so such a call can neither run unrecorded nor
 * be billed without a ledger entry.
 */
export interface AuxiliaryModelCall {
  readonly id: bigint;
  finish(outcome: AuxiliaryModelCallOutcome): void;
}

export interface AuxiliaryModelCallOutcome {
  readonly state: 'success' | 'error';
  readonly errorCode: string | null;
  /** Already redacted by the caller, which knows whether the panel or a model reads it. */
  readonly errorDetail: string | null;
  /** What the provider reported; absent when it never answered. */
  readonly usage?: Usage;
}

export interface OpenAuxiliaryModelCall {
  readonly provider: string;
  readonly model: string;
  /** 1 unless the feature repeats the same request; a repair is attempt 2. */
  readonly attempt?: number;
  readonly createdAt?: Date;
}

export function openAuxiliaryModelCall(orm: Orm, call: OpenAuxiliaryModelCall): AuxiliaryModelCall {
  const created = orm
    .insert(modelCalls)
    .values({
      role: 'tool',
      provider: call.provider,
      model: call.model,
      attempt: BigInt(call.attempt ?? 1),
      state: 'pending',
      toolsJson: '[]',
      createdAt: (call.createdAt ?? new Date()).toISOString(),
    })
    .returning({ id: modelCalls.id })
    .get();
  if (created === undefined) {
    throw new Error('model_calls insert returned no row');
  }
  const startedAt = performance.now();
  return {
    id: created.id,
    finish: ({ state, errorCode, errorDetail, usage }) => {
      orm.transaction(() => {
        orm
          .update(modelCalls)
          .set({
            state,
            errorCode,
            errorDetail,
            durationMs: BigInt(Math.round(performance.now() - startedAt)),
            ...(usage === undefined
              ? {}
              : {
                  inputTokens: BigInt(usage.input),
                  outputTokens: BigInt(usage.output),
                  cacheReadTokens: BigInt(usage.cacheRead),
                  cacheWriteTokens: BigInt(usage.cacheWrite),
                  totalTokens: BigInt(usage.totalTokens),
                  cost: usage.cost.total,
                }),
            finishedAt: new Date().toISOString(),
          })
          .where(eq(modelCalls.id, created.id))
          .run();
        recordModelCallCharge(orm, created.id);
      });
    },
  };
}
