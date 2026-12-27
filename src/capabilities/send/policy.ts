/**
 * What the `agent` configuration says about sending. The send tools, a replay
 * of them and the hosts' own rate checks all read the settings through here, so
 * a setting's configuration key and its default are known to this file only.
 */
import type { AgentRuntimeConfig, EmptyTextSendStrategy } from '../../platform/config/index.ts';
import type { ImSendRatePolicy } from '../../platform/im-host/policy.ts';

/** The part of a send environment that configuration decides. */
export interface SendPolicy {
  /**
   * Sliding-window send rate limit, applied per chat: a long-lived
   * invocation may legitimately send many times, but a loop must never flood
   * one group.
   */
  readonly sendRateLimit: ImSendRatePolicy;
  readonly maxTextLength: number | undefined;
  readonly disallowBlankLines: boolean;
  readonly allowReplyMessageMultipleTimes?: boolean;
  /**
   * Duplicate send guard: rejects a text or sticker identical to one this
   * invocation already published, or repeating its last message's content
   * under another reply target, and reports each rejection so the run can
   * stop a model that keeps repeating itself. Reply-policy bypass rejections
   * (`send_bypass`) report through the same hook. Absent when the guard is off.
   */
  readonly duplicateSendGuard?: { readonly onRejected: () => void };
  /**
   * What a text message without `text` does. Absent means `reject`; a
   * fallback list without a strategy keeps the pre-strategy random behavior.
   */
  readonly emptyTextStrategy?: EmptyTextSendStrategy;
  /**
   * Texts a text message without `text` is sent with under `random_text`,
   * one picked at random per message. Absent when no fallback texts apply.
   */
  readonly emptyTextFallback?: readonly string[];
}

/**
 * Resolves the send settings of one configuration. `onDuplicateRejected` hears
 * every rejection of the duplicate guard; a registry that never executes its
 * tools leaves it out.
 */
export function sendPolicy(agent: AgentRuntimeConfig, onDuplicateRejected?: () => void): SendPolicy {
  return {
    sendRateLimit: sendRateLimit(agent),
    maxTextLength: agent.send_max_text_length,
    disallowBlankLines: agent.send_disallow_blank_lines === true,
    allowReplyMessageMultipleTimes: agent.allow_reply_message_multiple_times === true,
    ...duplicateSendGuard(agent.send_duplicate_guard_enabled, onDuplicateRejected),
    emptyTextStrategy: agent.send_empty_text_strategy,
    ...(agent.send_empty_text_strategy === 'random_text'
      ? { emptyTextFallback: agent.send_empty_text_fallback_texts }
      : {}),
  };
}

export function sendRateLimit(agent: Pick<AgentRuntimeConfig, 'rate_limits'>): ImSendRatePolicy {
  return {
    sendsPerWindow: agent.rate_limits.sends_per_window,
    windowSeconds: agent.rate_limits.window_seconds,
  };
}

/** The guard option for `agent.send_duplicate_guard_enabled`; only an explicit `false` turns it off. */
export function duplicateSendGuard(
  enabled: boolean | undefined,
  onRejected: () => void = () => {},
): Pick<SendPolicy, 'duplicateSendGuard'> {
  return enabled === false ? {} : { duplicateSendGuard: { onRejected } };
}

/**
 * The strategy in force for one tool environment. A fallback list without an
 * explicit strategy keeps the pre-strategy behavior (random text).
 */
export function effectiveEmptyTextStrategy(
  policy: Pick<SendPolicy, 'emptyTextStrategy' | 'emptyTextFallback'>,
): EmptyTextSendStrategy {
  return policy.emptyTextStrategy ?? (policy.emptyTextFallback === undefined ? 'reject' : 'random_text');
}
