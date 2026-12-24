import { useMutation } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { Dialog } from '@tuuject/koi-react/dialog';
import { Field } from '@tuuject/koi-react/field';
import { Input } from '@tuuject/koi-react/input';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { modelKey, validId } from '@/components/chats/chat-options-draft.ts';
import { ChatSettingsFields } from '@/components/chats/chat-settings-fields.tsx';
import type { ChatSettings, ChatsView } from '@/lib/api/chats.ts';
import { createChat } from '@/lib/api/chats.ts';
import type { ThinkingLevel } from '@/lib/api/models.ts';
import type { ChatLanguage } from '@/lib/chat-language';
import { errorMessage } from '@/lib/errors';
import type { ChatHost } from '@/lib/host.ts';
import { isConfigConflict, modelInUseCount } from '@/lib/model-manager';
import { toast } from '@/lib/toast.ts';
import { useProviderWrite } from '@/lib/use-provider-write';

/** A Discord Snowflake is 17 to 19 digits that fit a signed 64-bit id; it stays a string and is compared as a BigInt. */
function validSnowflake(value: string): boolean {
  return /^[1-9][0-9]{16,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

function validChatId(host: ChatHost, value: string): boolean {
  return host === 'discord' ? validSnowflake(value) : validId(value);
}

export interface ChatDialogProps {
  /** `open` stays apart from the view so the title doesn't blank out while the exit fade plays. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: ChatsView;
  /** Remounts the form for every open: saving never starts from the previous draft. */
  readonly formKey: number;
}

/**
 * Add one Chat. The dialog root stays mounted for its transitions; only the
 * form inside remounts per open. Editing an existing Chat lives on the options
 * page the row's edit link opens.
 */
export function ChatDialog({ open, onOpenChange, view, formKey }: ChatDialogProps): ReactElement {
  const { t } = useTranslation();
  const formId = useId();
  const [pending, setPending] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && pending) {
          return;
        }
        onOpenChange(next);
      }}
      title={t('pages.chats.addChat')}
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            color="secondary"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={pending}>
            {pending ? t('common.saving') : t('pages.chats.saveChat')}
          </Button>
        </>
      }
    >
      <ChatForm
        key={formKey}
        formId={formId}
        view={view}
        onClose={() => onOpenChange(false)}
        onPendingChange={setPending}
      />
    </Dialog>
  );
}

function ChatForm({
  formId,
  view,
  onClose,
  onPendingChange,
}: {
  readonly formId: string;
  /** The whole view is captured when opened: background refetches cannot upgrade a stale form's revision. */
  readonly view: ChatsView;
  readonly onClose: () => void;
  readonly onPendingChange: (pending: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const write = useProviderWrite();
  const host = view.host_kind;
  const [id, setId] = useState('');
  const [topics, setTopics] = useState('');
  const [language, setLanguage] = useState<ChatLanguage | ''>('');
  const [model, setModel] = useState('inherit');
  const [thinking, setThinking] = useState<ThinkingLevel | 'inherit'>('inherit');
  const [validation, setValidation] = useState<string | null>(null);
  const effectiveKey = model === 'inherit' ? modelKey(view.defaults.provider ?? '', view.defaults.model ?? '') : model;
  const selected = view.models.find((item) => modelKey(item.provider, item.model) === effectiveKey);
  const levels = selected?.thinking_levels ?? [];
  const save = useMutation({
    mutationFn: (settings: ChatSettings) => createChat(host, { id: id.trim(), ...settings }, view.revision),
    onMutate: () => onPendingChange(true),
    onSuccess: (result) => {
      write.succeeded(result.apply);
      onClose();
    },
    onError: (error) => {
      write.failed(error);
      if (isConfigConflict(error)) {
        onClose();
        toast.error(t('pages.chats.configConflictEdit'));
      }
    },
    onSettled: () => onPendingChange(false),
  });
  const submit = (): void => {
    if (!validChatId(host, id.trim())) {
      setValidation(host === 'discord' ? t('pages.chats.invalidDiscordChatId') : t('pages.chats.invalidChatId'));
      return;
    }
    // A Discord channel has no Topics: its form has no such field and sends none.
    const topicIds = host === 'discord' || topics.trim().length === 0 ? null : topics.trim().split(/[\s,]+/);
    if (
      topicIds !== null &&
      (topicIds.some((topic) => !validId(topic, true)) || new Set(topicIds).size !== topicIds.length)
    ) {
      setValidation(t('pages.chats.invalidTopicIds'));
      return;
    }
    if (thinking === 'inherit' && model !== 'inherit') {
      setValidation(t('pages.chats.thinkingRequired'));
      return;
    }
    // An inherited identity may be incomplete: that saves as a legal chat that
    // starts no invocation, so only an identity that names a level is checked.
    const effectiveLevel = thinking === 'inherit' ? view.defaults.thinking_level : thinking;
    const override = model === 'inherit' ? null : selected;
    if (
      override === undefined ||
      (selected !== undefined && effectiveLevel !== null && !levels.includes(effectiveLevel))
    ) {
      setValidation(t('pages.chats.thinkingUnsupported'));
      return;
    }
    setValidation(null);
    save.mutate({
      ...(host === 'discord' ? {} : { topic_ids: topicIds }),
      language: language === '' ? null : language,
      provider: override?.provider ?? null,
      model: override?.model ?? null,
      thinking_level: thinking === 'inherit' ? null : thinking,
    });
  };
  return (
    <form
      id={formId}
      className={css({ '& > :not(:last-child)': { marginBlockEnd: '5' } })}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <fieldset
        disabled={save.isPending}
        className={css({ minInlineSize: '0', '& > :not(:last-child)': { marginBlockEnd: '5' } })}
      >
        <Field
          label={host === 'discord' ? t('pages.chats.discordChatIdLabel') : t('pages.chats.chatIdLabel')}
          help={host === 'discord' ? t('pages.chats.discordChatIdHint') : t('pages.chats.chatIdHint')}
        >
          <Input
            value={id}
            placeholder={
              host === 'discord' ? t('pages.chats.discordChatIdPlaceholder') : t('pages.chats.chatIdPlaceholder')
            }
            onChange={(event) => setId(event.target.value)}
            dir="ltr"
          />
        </Field>
        {host === 'discord' ? null : (
          <Field label={t('pages.chats.topicIdsLabel')} help={t('pages.chats.topicIdsHint')}>
            <Input
              value={topics}
              placeholder={t('pages.chats.allTopics')}
              onChange={(event) => setTopics(event.target.value)}
              dir="ltr"
            />
          </Field>
        )}
        <ChatSettingsFields
          view={view}
          language={language}
          model={model}
          thinking={thinking}
          disabled={save.isPending}
          onChange={(patch) => {
            if (patch.language !== undefined) {
              setLanguage(patch.language);
            }
            if (patch.model !== undefined) {
              setModel(patch.model);
            }
            if (patch.thinking !== undefined) {
              setThinking(patch.thinking);
            }
          }}
        />
      </fieldset>
      {validation !== null ? (
        <p role="alert" className={css({ textStyle: 'body', color: 'error-text' })}>
          {validation}
        </p>
      ) : null}
      {save.isError && modelInUseCount(save.error) === null ? (
        <p role="alert" className={css({ textStyle: 'body', color: 'error-text', overflowWrap: 'anywhere' })}>
          {errorMessage(save.error)}
        </p>
      ) : null}
    </form>
  );
}
