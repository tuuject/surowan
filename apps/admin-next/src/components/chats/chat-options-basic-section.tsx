import { Field } from '@tuuject/koi-react/field';
import { Input } from '@tuuject/koi-react/input';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingRow } from '@/components/business';
import { PageSection } from '@/components/sectioned-page';
import type { ChatsView } from '@/lib/api/chats.ts';
import type { ChatHost } from '@/lib/host.ts';
import type { BasicDraft } from './chat-options-draft.ts';
import { SectionError } from './chat-options-section-error.tsx';
import { ChatSettingsFields } from './chat-settings-fields.tsx';

export function BasicSection({
  host,
  id,
  group,
  view,
  draft,
  topicError,
  error,
  disabled,
  onChange,
}: {
  readonly host: ChatHost;
  readonly id: string;
  /** A private Chat has nobody else to open `/pause` to. */
  readonly group: boolean;
  readonly view: ChatsView;
  readonly draft: BasicDraft;
  /** Shown on the topic field; `error` covers the model and thinking level together. */
  readonly topicError: string | undefined;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<BasicDraft>) => void;
}): ReactElement {
  const { t } = useTranslation();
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
          <Field label={t('pages.chats.topicIdsLabel')} help={t('pages.chats.topicIdsHint')} error={topicError}>
            <Input
              value={draft.topicIds}
              placeholder={t('pages.chats.allTopics')}
              onChange={(event) => onChange({ topicIds: event.target.value })}
              dir="ltr"
            />
          </Field>
        )}
        <ChatSettingsFields
          view={view}
          language={draft.language}
          model={draft.model}
          thinking={draft.thinking}
          disabled={disabled}
          onChange={onChange}
        />
        {group ? (
          <SettingRow label={t('pages.chats.pauseByMembersLabel')} description={t('pages.chats.pauseByMembersHint')}>
            {({ id: switchId, describedBy }) => (
              <Switch
                id={switchId}
                aria-describedby={describedBy}
                checked={draft.pauseByMembers}
                onCheckedChange={(pauseByMembers) => onChange({ pauseByMembers })}
              />
            )}
          </SettingRow>
        ) : null}
      </fieldset>
      <SectionError message={error} />
    </PageSection>
  );
}
