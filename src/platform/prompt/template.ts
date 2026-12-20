import type { HostKind } from '../im-host/identity.ts';

export interface PromptTemplateModel {
  readonly provider: string;
  readonly model: string;
  /** Display nickname; absent means "not configured". */
  readonly nickname?: string;
}

/**
 * The Chat a template renders for. Everything is concrete and primitive so a
 * mustache section sees a boolean, not another object to unwrap. A prompt with
 * no Chat behind it (mouthpiece, doctor) gets an empty platform and every
 * boolean false.
 */
export interface PromptTemplateContext {
  readonly platform: HostKind | '';
  readonly is_telegram: boolean;
  readonly is_discord: boolean;
  readonly is_playground: boolean;
  readonly is_private: boolean;
  readonly is_group: boolean;
  readonly group_name: string;
}

export interface PromptTemplateValues {
  readonly agent: PromptTemplateModel;
  readonly vision: PromptTemplateModel;
  readonly timezone: string;
  readonly ctx: PromptTemplateContext;
}

export const EMPTY_PROMPT_TEMPLATE_CONTEXT: PromptTemplateContext = {
  platform: '',
  is_telegram: false,
  is_discord: false,
  is_playground: false,
  is_private: false,
  is_group: false,
  group_name: '',
};

export {
  boundPromptTemplateName,
  PROMPT_TEMPLATE_KEYS,
  renderPromptTemplate,
  unknownPromptTemplateNames,
  unknownPromptTemplateVariables,
  validatePromptTemplate,
} from './template-engine.ts';
