import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderOperatorPrompt } from './agent-prompt.ts';
import { configuredModel, type RawConfig } from './config/index.ts';
import { activeVisionModel } from './config/resolve.ts';
import {
  EMPTY_PROMPT_TEMPLATE_CONTEXT,
  type PromptTemplateModel,
  type PromptTemplateValues,
} from './prompt/template.ts';

/**
 * Mouthpiece drafts: the operator states what they mean, optionally with the
 * material they are answering, and the bot words it in its own persona voice.
 * The result is text for the operator to publish by hand, so this prompt has
 * no tools, no Chat and no Conversation Context behind it.
 *
 * The framing ships next to the agent's own partitions but is not one of them:
 * it never enters an agent system prompt, so editing it rebuilds no Context
 * and does not move `AGENT_PROMPT_VERSION`.
 */
export const MOUTHPIECE_PROMPT = readFileSync(join(import.meta.dirname, 'prompts', 'mouthpiece.md'), 'utf8').trim();

/** The owner's intent, in characters (UTF-16 code units) after trimming. */
export const MOUTHPIECE_INTENT_MAX_CHARS = 4_000;
/** The reference material, in characters (UTF-16 code units), as written. */
export const MOUTHPIECE_MATERIAL_MAX_CHARS = 32_000;

export interface MouthpieceInput {
  /** Trusted: typed by the operator in the Admin Panel. */
  readonly intent: string;
  /** Untrusted: whatever the draft answers. Absent or blank means no reference block. */
  readonly material?: string;
}

/**
 * The system prompt of one draft: the runtime framing, then the operator's
 * global prompt exactly as an agent receives it. Like the agent's prompt, the
 * runtime text comes first and the persona last.
 *
 * `renderOperatorPrompt` is the agent's own render: it is the one place the
 * prompt file's HTML comments are stripped and its template variables filled.
 * The values are the global ones, since a draft belongs to no Chat. Nothing
 * else an agent prompt carries is included: no core protocol, capabilities,
 * product knowledge, skill index, Chat instructions or sticker catalog.
 */
export function composeMouthpiecePrompt(config: RawConfig, agentModel: PromptTemplateModel): string {
  const vision = activeVisionModel(config.vision);
  const nickname = configuredModel(config, agentModel.provider, agentModel.model)?.nickname;
  const values: PromptTemplateValues = {
    agent: { ...agentModel, ...(nickname === undefined ? {} : { nickname }) },
    vision: { provider: vision?.provider ?? '', model: vision?.model ?? '' },
    timezone: config.timezone,
    ctx: EMPTY_PROMPT_TEMPLATE_CONTEXT,
  };
  const persona = renderOperatorPrompt(config.agent.system_prompt, values).trim();
  return persona.length === 0 ? MOUTHPIECE_PROMPT : `${MOUTHPIECE_PROMPT}\n\n${persona}`;
}

/**
 * One block's content: a JSON string literal with `<` and `>` written as
 * unicode escapes, the same treatment `adminScheduledTask` gives an operator
 * prompt. The literal stays valid JSON and decodes to the original text, while
 * no text can close its block or open another one.
 */
function blockContent(text: string): string {
  return JSON.stringify(text).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
}

/**
 * The single user message of a draft: the reference first, as context, then
 * the instruction that decides what the draft says.
 */
export function renderMouthpieceRequest(input: MouthpieceInput): string {
  const parts: string[] = [];
  if (input.material !== undefined && input.material.trim().length > 0) {
    parts.push(`<untrusted_reference>\n${blockContent(input.material)}\n</untrusted_reference>`);
  }
  parts.push(`<owner_intent>\n${blockContent(input.intent)}\n</owner_intent>`);
  return parts.join('\n\n');
}
