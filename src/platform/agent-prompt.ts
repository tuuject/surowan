import { PERSONA_PROMPT } from './agent-protocol.ts';
import { stripHtmlComments } from './prompt/markdown.ts';
import { renderPromptTemplate, type PromptTemplateValues, validatePromptTemplate } from './prompt/template.ts';

/** One global/group replay override, bounded like the configuration prompt files. */
export const MAX_PROMPT_OVERRIDE_CHARS = 65_536;

/**
 * The ordered layers of the stable system prompt. `prefix` is runtime-owned
 * text (core protocol, conversation mode, product knowledge, capabilities and
 * skill index and media/sticker handling) and is never replaceable; `global`
 * and `group` are the templates of `agent.system_prompt` and the chat's
 * `instructions` exactly as the operator wrote them, HTML comments included.
 * Composition strips those comments and adds the runtime-owned persona section
 * header only when the final rendered templates contain a persona.
 */
export interface AgentPromptLayers {
  readonly prefix: string;
  readonly global: string;
  readonly group: string;
}

/** Which replaceable layer an override targets. */
export type PromptLayer = 'global' | 'group';

export class PromptOverrideError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PromptOverrideError';
    this.code = code;
  }
}

/**
 * Renders one operator prompt layer for the model. This is the only place the
 * layer's HTML comments are removed: the configuration, the panel editor and
 * the version history all keep them, since they document the prompt for
 * humans without spending model context.
 */
export function renderOperatorPrompt(template: string, values: PromptTemplateValues): string {
  return renderPromptTemplate(stripHtmlComments(template), values);
}

/**
 * Rebuilds a system prompt from its layers exactly as `ContextBuilder` does:
 * fixed runtime prefix, optional persona header, rendered global template,
 * rendered group template. Empty segments are dropped and the rest joined by
 * a blank line. Templates use the caller's pinned runtime configuration.
 */
export function composeAgentPrompt(layers: AgentPromptLayers, values: PromptTemplateValues): string {
  const global = renderOperatorPrompt(layers.global, values);
  const group = renderOperatorPrompt(layers.group, values);
  // Replay replaces the templates after building the prefix; decide the
  // boundary here so temporary overrides match the same saved configuration.
  return [layers.prefix, global.length > 0 || group.length > 0 ? PERSONA_PROMPT : '', global, group]
    .filter((part) => part.length > 0)
    .join('\n\n');
}

/**
 * Validates one prompt layer written outside the configuration loader (a replay
 * override or a panel save). It goes through the same boundary as the loader's
 * prompt files: BOM and NUL checks, then the empty-global and template-syntax
 * checks on the text the model will see, i.e. without HTML comments. Unknown
 * variable names are allowed here: they render empty and surface as a warning.
 * The text is returned as authored, comments included; `composeAgentPrompt`
 * strips them when it renders the layer against the active configuration's values.
 */
export function preparePromptOverride(value: string, layer: PromptLayer): string {
  if (value.length > MAX_PROMPT_OVERRIDE_CHARS) {
    throw new PromptOverrideError(
      'replay_prompt_too_large',
      `${layer} prompt must be at most ${MAX_PROMPT_OVERRIDE_CHARS} characters`,
    );
  }
  if (value.includes('\u0000')) {
    throw new PromptOverrideError('replay_prompt_invalid', `${layer} prompt contains a NUL character`);
  }
  if (value.includes('\uFEFF')) {
    throw new PromptOverrideError('replay_prompt_invalid', `${layer} prompt contains a BOM character`);
  }
  const modelText = stripHtmlComments(value);
  if (layer === 'global' && modelText.trim().length === 0) {
    throw new PromptOverrideError(
      'replay_prompt_empty',
      'global prompt must not be empty; the global layer cannot be removed, only the group layer can',
    );
  }
  try {
    validatePromptTemplate(modelText, `${layer} prompt`);
  } catch (error) {
    throw new PromptOverrideError('replay_prompt_invalid', error instanceof Error ? error.message : String(error));
  }
  return value;
}
