import { Field } from '@tuuject/koi-react/field';
import { Input } from '@tuuject/koi-react/input';
import { Select } from '@tuuject/koi-react/select';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageSection } from '@/components/sectioned-page';
import type { ChatsView } from '@/lib/api/chats.ts';
import { CHAT_LANGUAGE_LABELS, CHAT_LANGUAGES, type ChatLanguage } from '@/lib/chat-language';
import { thinkingLevelLabel } from '@/lib/format';
import type { ChatHost } from '@/lib/host.ts';
import { isThinkingLevel } from '@/lib/model-manager';
import { type BasicDraft, modelKey } from './chat-options-draft.ts';

export function BasicSection({
  host,
  id,
  view,
  draft,
  disabled,
  onChange,
}: {
  readonly host: ChatHost;
  readonly id: string;
  readonly view: ChatsView;
  readonly draft: BasicDraft;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<BasicDraft>) => void;
}): ReactElement {
  const { t } = useTranslation();
  const effectiveKey =
    draft.model === 'inherit' ? modelKey(view.defaults.provider ?? '', view.defaults.model ?? '') : draft.model;
  const selected = view.models.find((item) => modelKey(item.provider, item.model) === effectiveKey);
  const levels = selected?.thinking_levels ?? [];
  const inheritAllowed = draft.model === 'inherit';
  const inheritSupported = view.defaults.thinking_level !== null && levels.includes(view.defaults.thinking_level);
  return (
    <PageSection id="basic" title={t('pages.chats.options.basicTitle')}>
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
        <Field
          label={host === 'discord' ? t('pages.chats.discordChatIdLabel') : t('pages.chats.chatIdLabel')}
          help={host === 'discord' ? t('pages.chats.discordChatIdHint') : t('pages.chats.chatIdHint')}
        >
          <Input value={id} readOnly dir="ltr" />
        </Field>
        {host === 'discord' ? null : (
          <Field label={t('pages.chats.topicIdsLabel')} help={t('pages.chats.topicIdsHint')}>
            <Input
              value={draft.topicIds}
              placeholder={t('pages.chats.allTopics')}
              onChange={(event) => onChange({ topicIds: event.target.value })}
              dir="ltr"
            />
          </Field>
        )}
        <Field id="chat-language" label={t('pages.chats.chatLanguageLabel')} help={t('pages.chats.chatLanguageHint')}>
          <Select
            value={draft.language}
            onChange={(event) => onChange({ language: event.target.value as ChatLanguage | '' })}
          >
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
            value={draft.model}
            onChange={(event) => {
              const value = event.target.value;
              const next = view.models.find((item) => modelKey(item.provider, item.model) === value);
              onChange({
                model: value,
                thinking: value === 'inherit' ? 'inherit' : (next?.thinking_levels[0] ?? 'off'),
              });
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
            value={draft.thinking}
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
    </PageSection>
  );
}
