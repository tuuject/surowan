import type { Api, Model, ProviderStreams } from '@earendil-works/pi-ai';
import { adjustMaxTokensForThinking } from '@earendil-works/pi-ai/api/simple-options';

/**
 * Thinking on Anthropic's own endpoint.
 *
 * Pi asks for a token budget (`thinking.type: enabled`) unless a model carries
 * its catalog's compat flags, and registered models are built from the
 * configuration alone. Claude models after 4.5 take an effort level instead, and
 * most of them answer a budget with HTTP 400. The rules go by model id because a
 * custom provider, or a model newer than Pi's catalog, has no entry to read.
 *
 * Gateways (OpenRouter and the like) translate the budget form themselves and
 * are left alone.
 */
const ANTHROPIC_HOST = 'api.anthropic.com';

/** Claude up to 4.5 only takes a token budget. The list is closed: later models take an effort. */
const BUDGET_ONLY = /^claude-(?:\d|instant|(?:opus|sonnet|haiku)-4(?:-[015])?(?:-\d{8})?$)/;

/** The effort models that accept `disabled`; every other one always thinks. */
const CAN_STOP_THINKING = /^claude-(?:opus-(?:4-[678]|5)|sonnet-(?:4-6|5)|haiku-5-5)(?:-\d{8})?$/;

const BINDING_CONTROLS_BETA = 'thinking-binding-controls-2026-08-01';

interface ClaudeMessage {
  readonly role: string;
  readonly content: string | readonly { readonly type: string }[];
}

/** The fields of Pi's Messages request this module reads or replaces. */
interface ClaudePayload {
  readonly thinking?: { readonly type: string };
  readonly messages: readonly ClaudeMessage[];
  readonly betas?: readonly string[];
}

/** Wraps an adapter's `streamSimple`; requests to other models and endpoints pass through untouched. */
export function withClaudeThinking(streamSimple: ProviderStreams['streamSimple']): ProviderStreams['streamSimple'] {
  return (model, context, options) => {
    if (!takesEffort(model)) {
      return streamSimple(model, context, options);
    }
    // A model that cannot stop thinking gets the least of it instead of a 400.
    const level = options?.reasoning ?? (CAN_STOP_THINKING.test(model.id) ? undefined : 'low');
    const { off: _off, ...levels } = model.thinkingLevelMap ?? {};
    return streamSimple(
      {
        ...model,
        // Most of these models think unless told otherwise, so one configured as
        // non-reasoning needs the explicit setting as much as the others.
        reasoning: true,
        thinkingLevelMap: levels,
        compat: { ...model.compat, forceAdaptiveThinking: true },
      },
      context,
      {
        ...options,
        ...(level === undefined ? {} : { reasoning: level }),
        // Thinking counts against `max_tokens`. Callers cap the answer, so the
        // thinking gets its room on top, as Pi does for a budget.
        ...(level === undefined || options?.maxTokens === undefined
          ? {}
          : { maxTokens: adjustMaxTokensForThinking(options.maxTokens, model.maxTokens, level).maxTokens }),
        onPayload: async (payload) => {
          const sent = settleReplayedThinking(payload as ClaudePayload);
          return (await options?.onPayload?.(sent, model)) ?? sent;
        },
      },
    );
  };
}

function takesEffort(model: Model<Api>): boolean {
  return (
    model.api === 'anthropic-messages' &&
    model.id.startsWith('claude-') &&
    !BUDGET_ONLY.test(model.id) &&
    URL.parse(model.baseUrl)?.hostname === ANTHROPIC_HOST
  );
}

/**
 * Newer models tie a thinking block to everything sent before it, and reject the
 * request once that changed: context GC cut the head, or the prompt or the Tool
 * list is different. `drop_block` has the API leave out just those blocks.
 * `disabled` does not accept that setting, so there the blocks are left out here.
 */
function settleReplayedThinking(payload: ClaudePayload): ClaudePayload {
  if (payload.thinking?.type === 'disabled') {
    return { ...payload, messages: payload.messages.flatMap(withoutThinking) };
  }
  return {
    ...payload,
    thinking: { ...payload.thinking, type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
    betas: [...(payload.betas ?? []), BINDING_CONTROLS_BETA],
  } as ClaudePayload;
}

function withoutThinking(message: ClaudeMessage): ClaudeMessage[] {
  if (message.role !== 'assistant' || typeof message.content === 'string') {
    return [message];
  }
  const content = message.content.filter((block) => block.type !== 'thinking' && block.type !== 'redacted_thinking');
  return content.length === 0 ? [] : [{ ...message, content }];
}
