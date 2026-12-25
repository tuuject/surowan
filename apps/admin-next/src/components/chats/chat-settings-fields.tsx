import { Field } from '@tuuject/koi-react/field';
import { Select } from '@tuuject/koi-react/select';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatsView } from '@/lib/api/chats.ts';
import type { ThinkingLevel } from '@/lib/api/models.ts';
import { CHAT_LANGUAGE_LABELS, CHAT_LANGUAGES, type ChatLanguage } from '@/lib/chat-language';
import { thinkingLevelLabel } from '@/lib/format';
import { isThinkingLevel } from '@/lib/model-manager';
import { modelKey } from './chat-options-draft.ts';

/** The language / model / thinking fields the add dialog and the options page share. */
export interface ChatSettingsFieldsProps {
  readonly view: ChatsView;
  readonly language: ChatLanguage | '';
  readonly model: string;
  readonly thinking: ThinkingLevel | 'inherit';
  readonly disabled: boolean;
  readonly onChange: (patch: {
    readonly language?: ChatLanguage | '';
    readonly model?: string;
    readonly thinking?: ThinkingLevel | 'inherit';
  }) => void;
}

export function ChatSettingsFields({
  view,
  language,
  model,
  thinking,
  disabled,
  onChange,
}: ChatSettingsFieldsProps): ReactElement {
  const { t } = useTranslation();
  const effectiveKey = model === 'inherit' ? modelKey(view.defaults.provider ?? '', view.defaults.model ?? '') : model;
  const selected = view.models.find((item) => modelKey(item.provider, item.model) === effectiveKey);
  const levels = selected?.thinking_levels ?? [];
  const inheritAllowed = model === 'inherit';
  const inheritSupported = view.defaults.thinking_level !== null && levels.includes(view.defaults.thinking_level);
  return (
    <fieldset
      disabled={disabled}
      className={css({
        minInlineSize: '0',
        margin: '0',
        padding: '0',
        border: '0',
        '& > :not(:last-child)': { marginBlockEnd: '5' },
      })}
    >
      <Field id="chat-language" label={t('pages.chats.chatLanguageLabel')} help={t('pages.chats.chatLanguageHint')}>
        <Select value={language} onChange={(event) => onChange({ language: event.target.value as ChatLanguage | '' })}>
          <option value="">{t('pages.chats.chatLanguageDefault')}</option>
          {CHAT_LANGUAGES.map((code) => (
            <option key={code} value={code} dir="auto">
              {CHAT_LANGUAGE_LABELS[code]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('pages.chats.agentModelLabel')} help={t('pages.chats.modelHint')}>
        <Select
          value={model}
          onChange={(event) => {
            const value = event.target.value;
            const next = view.models.find((item) => modelKey(item.provider, item.model) === value);
            onChange({ model: value, thinking: value === 'inherit' ? 'inherit' : (next?.thinking_levels[0] ?? 'off') });
          }}
        >
          <option value="inherit">
            {t('pages.chats.globalDefaultModel', { model: `${view.defaults.provider} / ${view.defaults.model}` })}
          </option>
          {view.models.map((item) => (
            <option key={modelKey(item.provider, item.model)} value={modelKey(item.provider, item.model)}>
              {item.provider} / {item.model}
            </option>
          ))}
        </Select>
      </Field>
      <Field id="chat-thinking" label={t('pages.chats.thinkingLabel')}>
        <Select
          value={thinking}
          onChange={(event) => {
            const value = event.target.value;
            if (value === 'inherit' || isThinkingLevel(value)) {
              onChange({ thinking: value });
            }
          }}
        >
          {inheritAllowed ? (
            <option value="inherit" disabled={!inheritSupported}>
              {t('pages.chats.globalDefaultLevel', { level: thinkingLevelLabel(view.defaults.thinking_level) })}
              {inheritSupported ? '' : t('pages.chats.unsupportedSuffix')}
            </option>
          ) : null}
          {levels.map((level) => (
            <option key={level} value={level}>
              {thinkingLevelLabel(level)}
            </option>
          ))}
        </Select>
      </Field>
    </fieldset>
  );
}
