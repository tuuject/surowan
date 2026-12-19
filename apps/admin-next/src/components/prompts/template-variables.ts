/**
 * The template variables the Admin panel offers for insertion. The keys must
 * mirror `PROMPT_TEMPLATE_KEYS` in `src/platform/prompt-template.ts`; the
 * parity test in `test/prompts/admin-template-variables-parity.test.ts`
 * enforces it.
 */

import type { prompts as promptsEn } from '../../locales/en/pages/prompts.ts';

export type TemplateVariableGroup = 'agent' | 'vision' | 'other';

/** A Prompts-page translation key (`pages.prompts.*`). */
type PromptsKey = `pages.prompts.${keyof typeof promptsEn}`;

export interface TemplateVariable {
  readonly key: string;
  readonly group: TemplateVariableGroup;
  /** Translation key for the short description of what the variable resolves to. */
  readonly descriptionKey: PromptsKey;
}

export const TEMPLATE_VARIABLE_GROUPS: readonly {
  readonly id: TemplateVariableGroup;
  readonly labelKey: PromptsKey;
}[] = [
  { id: 'agent', labelKey: 'pages.prompts.templateVariablesAgent' },
  { id: 'vision', labelKey: 'pages.prompts.templateVariablesVision' },
  { id: 'other', labelKey: 'pages.prompts.templateVariablesOther' },
];

export const TEMPLATE_VARIABLES: readonly TemplateVariable[] = [
  {
    key: 'agent.nickname',
    group: 'agent',
    descriptionKey: 'pages.prompts.templateVariableAgentNickname',
  },
  {
    key: 'agent.provider',
    group: 'agent',
    descriptionKey: 'pages.prompts.templateVariableAgentProvider',
  },
  {
    key: 'agent.model',
    group: 'agent',
    descriptionKey: 'pages.prompts.templateVariableAgentModel',
  },
  {
    key: 'vision.provider',
    group: 'vision',
    descriptionKey: 'pages.prompts.templateVariableVisionProvider',
  },
  {
    key: 'vision.model',
    group: 'vision',
    descriptionKey: 'pages.prompts.templateVariableVisionModel',
  },
  {
    key: 'timezone',
    group: 'other',
    descriptionKey: 'pages.prompts.templateVariableTimezone',
  },
];

/** The exact form docs use, with spaces inside the braces. */
export function templateVariableToken(key: string): string {
  return `{{ ${key} }}`;
}
