import { Select } from '@tuuject/koi-react/select';
import { Skeleton } from '@tuuject/koi-react/skeleton';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Panel } from '@/components/layout/panel';
import type { DictionaryChatOption } from '@/lib/api/dictionary.ts';
import { dictionaryErrorMessage } from '@/lib/dictionary.ts';
import { type ChatRef, chatLabelText, chatRefValue, parseChatRefValue } from '@/lib/host.ts';

export interface DictionaryScopePanelProps {
  readonly chat: ChatRef | null;
  readonly chats: readonly DictionaryChatOption[];
  readonly chatsPending: boolean;
  readonly chatsFailed: boolean;
  readonly chatsError: unknown;
  readonly onSelect: (chat: ChatRef | null) => void;
}

/** Global / group scope selector; `null` means global. */
export function DictionaryScopePanel({
  chat,
  chats,
  chatsPending,
  chatsFailed,
  chatsError,
  onSelect,
}: DictionaryScopePanelProps): ReactElement {
  const { t } = useTranslation();
  // A deep-linked chat can be absent while the chat list loads, after it fails,
  // or when the chat is no longer available. Keep it visible so the selector
  // never mislabels the active scope as the global dictionary.
  const missingScope =
    chat !== null && !chats.some((option) => option.host_kind === chat.host && option.id === chat.chat);

  return (
    <Panel title={t('dictionary.scope.label')} className={css({ alignSelf: 'flex-start' })}>
      <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '3' } })}>
        <Select
          className={css({ width: '100%' })}
          aria-label={t('dictionary.scope.label')}
          value={chat === null ? '__global__' : chatRefValue(chat)}
          onChange={(event) => {
            const value = event.target.value;
            onSelect(value === '__global__' ? null : parseChatRefValue(value));
          }}
        >
          <option value="__global__">{t('dictionary.scope.global')}</option>
          {missingScope && chat !== null ? (
            <option value={chatRefValue(chat)}>
              {t('dictionary.scope.groupOption', {
                name: chatLabelText({ host_kind: chat.host, title: null, host_chat_id: chat.chat }),
              })}
            </option>
          ) : null}
          {chats.map((option) => (
            <option
              key={chatRefValue({ host: option.host_kind, chat: option.id })}
              value={chatRefValue({ host: option.host_kind, chat: option.id })}
            >
              {t('dictionary.scope.groupOption', {
                name: chatLabelText({ host_kind: option.host_kind, title: option.title, host_chat_id: option.id }),
              })}
            </option>
          ))}
        </Select>
        <p className={css({ textStyle: 'small', color: 'text-muted' })}>{t('dictionary.scope.groupHint')}</p>
        {chatsPending ? <Skeleton className={css({ height: '32px', width: '100%' })} /> : null}
        {chatsFailed ? (
          <p className={css({ textStyle: 'body', color: 'error-text', overflowWrap: 'anywhere' })}>
            {dictionaryErrorMessage(chatsError)}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
