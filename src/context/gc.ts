import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ContextWindowRow } from './store/types.ts';

/**
 * Discard-only Context GC. Retention is expressed as "how many `send` calls stay
 * visible": collection jumps to an older checkpoint — the start of an injected
 * batch — so one GC crosses several sends instead of trimming message by
 * message. Nothing is ever summarized; dropped history is simply gone. The token
 * ratio is the safety valve for transcripts that grow without many sends (long
 * tool chains).
 */

export type { ContextWindowRow } from './store/types.ts';

export interface ContextGcOptions {
  readonly retainedSendsTarget: number;
  readonly retainedSendsMax: number;
  readonly hardTokenRatio: number;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  /** Estimated input tokens of the current loop context. */
  readonly estimatedInputTokens: number;
  readonly headSeq: bigint;
  /** One entry per loop message, in transcript order; `null` for filtered rows. */
  readonly transcriptSeqs: readonly (bigint | null)[];
  readonly window: readonly ContextWindowRow[];
  readonly messages: readonly AgentMessage[];
}

export interface ContextGcPlan {
  readonly targetSeq: bigint;
  readonly retainedIndex: number;
  readonly beforeTokens: number;
  readonly afterTokens: number;
  readonly beforeSends: number;
  readonly afterSends: number;
  readonly beforeMessages: number;
  readonly afterMessages: number;
}

const TOKEN_TARGET_FRACTION = 0.8;

/**
 * Decides whether this turn boundary should collect, and where the retained
 * segment would start. Returns `undefined` when nothing should change.
 */
export function planContextGc(options: ContextGcOptions): ContextGcPlan | undefined {
  const rows = options.window;
  if (rows.length === 0) {
    return undefined;
  }
  const beforeSends = countSends(rows, options.headSeq);
  const tokenPressure =
    options.estimatedInputTokens + options.maxOutputTokens >= options.contextWindow * options.hardTokenRatio;
  if (beforeSends <= options.retainedSendsMax && !tokenPressure) {
    return undefined;
  }
  const checkpoints = rows.filter((row) => row.isCheckpoint && row.seq > options.headSeq);
  if (checkpoints.length === 0) {
    // Cold start: no checkpoint above the head yet, so there is nothing safe to
    // cut to. The caller falls back to closing mode instead.
    return undefined;
  }
  const softLimit = options.contextWindow * options.hardTokenRatio * TOKEN_TARGET_FRACTION;
  // What a request carries besides the retained rows: tool definitions, and
  // whatever the provider counted above our own estimate. Together with the
  // output ceiling it also counts toward the pressure check above, so a cut that
  // ignored it could land right back under pressure and collect on every turn.
  const overheadTokens = Math.max(0, options.estimatedInputTokens - sumTokens(rows));
  const budget = softLimit - options.maxOutputTokens - overheadTokens;
  // Under token pressure a cut that keeps the transcript over budget relieves
  // nothing, however many sends it keeps.
  const fitsTokens = (seq: bigint): boolean => !tokenPressure || tokensFrom(rows, seq) <= budget;
  const target =
    // Newest checkpoint that still keeps `retained_sends_target` sends: the
    // window slides instead of trimming message by message, exactly what the
    // "keep the latest ~N sends" requirement asks for.
    checkpoints
      .toReversed()
      .find(
        (candidate) => countSends(rows, candidate.seq) >= options.retainedSendsTarget && fitsTokens(candidate.seq),
      ) ??
    // Send-light histories (a bot that mostly listens, long tool chains): no cut
    // keeps enough sends, so keep as much history as the budget holds.
    checkpoints.find((candidate) => tokensFrom(rows, candidate.seq) <= budget) ??
    // The output ceiling and the overhead leave no room for history at all: no
    // cut can relieve the pressure, so keep only the newest batch.
    checkpoints.toReversed().find((candidate) => tokensFrom(rows, candidate.seq) <= softLimit);
  if (target === undefined) {
    return undefined;
  }
  const retainedIndex = options.transcriptSeqs.indexOf(target.seq);
  if (retainedIndex <= 0) {
    return undefined;
  }
  const retained = options.messages.slice(retainedIndex);
  if (!isRenderable(retained)) {
    return undefined;
  }
  return {
    targetSeq: target.seq,
    retainedIndex,
    beforeTokens: sumTokens(rows),
    afterTokens: tokensFrom(rows, target.seq),
    beforeSends,
    afterSends: countSends(rows, target.seq),
    beforeMessages: rows.length,
    afterMessages: rows.filter((row) => row.seq >= target.seq).length,
  };
}

function countSends(rows: readonly ContextWindowRow[], fromSeq: bigint): number {
  return rows.filter((row) => row.seq >= fromSeq && row.sendSeq !== null).length;
}

function tokensFrom(rows: readonly ContextWindowRow[], fromSeq: bigint): number {
  return rows.filter((row) => row.seq >= fromSeq).reduce((total, row) => total + Number(row.estTokens), 0);
}

function sumTokens(rows: readonly ContextWindowRow[]): number {
  return rows.reduce((total, row) => total + Number(row.estTokens), 0);
}

/**
 * Structural guard for a retained segment.
 *
 * `pi-ai` only repairs missing tool results; an orphan `toolResult` is sent
 * as-is and makes the provider reject the request, so a segment must never
 * start with one and every tool result must have its assistant tool call
 * somewhere ahead of it.
 */
export function isRenderable(messages: readonly AgentMessage[]): boolean {
  const first = messages[0];
  if (first === undefined || first.role !== 'user') {
    return false;
  }
  const pendingCalls = new Set<string>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'toolCall') {
          pendingCalls.add(block.id);
        }
      }
      continue;
    }
    if (message.role === 'toolResult') {
      if (!pendingCalls.has(message.toolCallId)) {
        return false;
      }
      pendingCalls.delete(message.toolCallId);
    }
  }
  return true;
}
