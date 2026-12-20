/**
 * The template variables the Admin panel offers for insertion. The keys must
 * mirror `PROMPT_TEMPLATE_KEYS` in `src/platform/prompt/template.ts`; the
 * parity test in `test/prompts/admin-template-variables-parity.test.ts`
 * enforces it.
 */

import type { prompts as promptsEn } from '../../locales/en/pages/prompts.ts';

export type TemplateVariableGroup = 'agent' | 'vision' | 'chat' | 'other';

/** A Prompts-page translation key (`pages.prompts.*`). */
type PromptsKey = `pages.prompts.${keyof typeof promptsEn}`;

export type TemplateVariableKind = 'value' | 'section';

export interface TemplateVariable {
  readonly key: string;
  readonly group: TemplateVariableGroup;
  readonly kind: TemplateVariableKind;
  /** Translation key for the short description of what the variable resolves to. */
  readonly descriptionKey: PromptsKey;
}

export type TemplateVariableInsertion =
  | { readonly kind: 'insert'; readonly text: string }
  | { readonly kind: 'wrap'; readonly before: string; readonly after: string };

export const TEMPLATE_VARIABLE_GROUPS: readonly {
  readonly id: TemplateVariableGroup;
  readonly labelKey: PromptsKey;
}[] = [
  { id: 'agent', labelKey: 'pages.prompts.templateVariablesAgent' },
  { id: 'vision', labelKey: 'pages.prompts.templateVariablesVision' },
  { id: 'chat', labelKey: 'pages.prompts.templateVariablesChat' },
  { id: 'other', labelKey: 'pages.prompts.templateVariablesOther' },
];

export const TEMPLATE_VARIABLES: readonly TemplateVariable[] = [
  {
    key: 'agent.nickname',
    group: 'agent',
    kind: 'value',
    descriptionKey: 'pages.prompts.templateVariableAgentNickname',
  },
  {
    key: 'agent.provider',
    group: 'agent',
    kind: 'value',
    descriptionKey: 'pages.prompts.templateVariableAgentProvider',
  },
  {
    key: 'agent.model',
    group: 'agent',
    kind: 'value',
    descriptionKey: 'pages.prompts.templateVariableAgentModel',
  },
  {
    key: 'vision.provider',
    group: 'vision',
    kind: 'value',
    descriptionKey: 'pages.prompts.templateVariableVisionProvider',
  },
  {
    key: 'vision.model',
    group: 'vision',
    kind: 'value',
    descriptionKey: 'pages.prompts.templateVariableVisionModel',
  },
  {
    key: 'ctx.platform',
    group: 'chat',
    kind: 'value',
    descriptionKey: 'pages.prompts.templateVariableCtxPlatform',
  },
  {
    key: 'ctx.group_name',
    group: 'chat',
    kind: 'value',
    descriptionKey: 'pages.prompts.templateVariableCtxGroupName',
  },
  {
    key: 'ctx.is_telegram',
    group: 'chat',
    kind: 'section',
    descriptionKey: 'pages.prompts.templateVariableCtxIsTelegram',
  },
  {
    key: 'ctx.is_discord',
    group: 'chat',
    kind: 'section',
    descriptionKey: 'pages.prompts.templateVariableCtxIsDiscord',
  },
  {
    key: 'ctx.is_playground',
    group: 'chat',
    kind: 'section',
    descriptionKey: 'pages.prompts.templateVariableCtxIsPlayground',
  },
  {
    key: 'ctx.is_private',
    group: 'chat',
    kind: 'section',
    descriptionKey: 'pages.prompts.templateVariableCtxIsPrivate',
  },
  {
    key: 'ctx.is_group',
    group: 'chat',
    kind: 'section',
    descriptionKey: 'pages.prompts.templateVariableCtxIsGroup',
  },
  {
    key: 'timezone',
    group: 'other',
    kind: 'value',
    descriptionKey: 'pages.prompts.templateVariableTimezone',
  },
];

/** The exact form docs use, with spaces inside the braces. */
export function templateVariableToken(key: string): string {
  return `{{ ${key} }}`;
}

/** The paired tags a boolean section inserts, with no inner spaces. */
export function templateVariableSection(key: string): { readonly before: string; readonly after: string } {
  return { before: `{{#${key}}}`, after: `{{/${key}}}` };
}

/** Compact menu label: values show their token, sections their opening and closing tags. */
export function templateVariableLabel(variable: TemplateVariable): string {
  if (variable.kind === 'section') {
    const { before, after } = templateVariableSection(variable.key);
    return `${before}…${after}`;
  }
  return templateVariableToken(variable.key);
}

/** What picking one menu item does to the editor. */
export function templateVariableInsertion(variable: TemplateVariable): TemplateVariableInsertion {
  if (variable.kind === 'section') {
    return { kind: 'wrap', ...templateVariableSection(variable.key) };
  }
  return { kind: 'insert', text: templateVariableToken(variable.key) };
}
