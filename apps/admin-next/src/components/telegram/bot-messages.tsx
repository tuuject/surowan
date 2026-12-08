import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingRow } from '@/components/business';
import { Panel } from '@/components/layout/panel';
import type { ConnectionApplySummary, ConnectionViewBase } from '@/lib/api/connection.ts';
import { putDiscordBotMessages } from '@/lib/api/discord.ts';
import { putTelegramBotMessages } from '@/lib/api/telegram.ts';
import { errorMessage } from '@/lib/errors';
import type { ChatHost } from '@/lib/host.ts';
import { discordQuery, telegramQuery } from '@/lib/queries';
import { useProviderWrite } from '@/lib/use-provider-write';

/** Each host's own endpoint and cache entry; the copy below differs only in the label. */
const HOST_BOT_MESSAGES = {
  telegram: { put: putTelegramBotMessages, queryKey: telegramQuery.queryKey },
  discord: { put: putDiscordBotMessages, queryKey: discordQuery.queryKey },
} as const;

function useBotMessagesSave(host: ChatHost) {
  const queryClient = useQueryClient();
  const write = useProviderWrite();
  const { put, queryKey } = HOST_BOT_MESSAGES[host];
  return useMutation<
    ConnectionViewBase<string> & { readonly apply: ConnectionApplySummary },
    Error,
    { readonly enabled: boolean; readonly revision: string }
  >({
    mutationFn: ({ enabled, revision }) => put(enabled, revision),
    onSuccess: ({ apply, ...view }) => {
      queryClient.setQueryData(queryKey as readonly string[], view);
      write.succeeded(apply);
    },
    onError: (error) => {
      write.failed(error);
      // A revision conflict means this view's If-Match is stale.
      void queryClient.invalidateQueries({ queryKey });
    },
  });
}

/**
 * Whether messages from other bots are kept. Saving applies at once and stops
 * the host's runs in progress, which the panel description says up front.
 */
export function BotMessagesPanel({
  view,
  host,
}: {
  readonly view: ConnectionViewBase<string>;
  readonly host: ChatHost;
}): ReactElement {
  const { t } = useTranslation();
  // Owned above the form: a save re-mounts the form with the new saved value,
  // and a failed save's message must survive that.
  const save = useBotMessagesSave(host);
  const { saved, active } = view.process_bot_messages;
  return (
    <Panel title={t('pages.telegram.botMessagesTitle')} description={t('pages.telegram.botMessagesDescription')}>
      {/* Re-mount only when the saved value changes, so a token save or a status poll keeps the draft. */}
      <BotMessagesForm
        key={String(saved)}
        host={host}
        revision={view.revision}
        saved={saved}
        active={active}
        save={save}
      />
    </Panel>
  );
}

function BotMessagesForm({
  host,
  revision,
  saved,
  active,
  save,
}: {
  readonly host: ChatHost;
  readonly revision: string;
  readonly saved: boolean;
  readonly active: boolean;
  readonly save: ReturnType<typeof useBotMessagesSave>;
}): ReactElement {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(saved);
  const changed = enabled !== saved;

  return (
    <form
      noValidate
      className={css({ display: 'flex', flexDirection: 'column', gap: '5' })}
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !save.isPending) {
          save.mutate({ enabled, revision });
        }
      }}
    >
      <div className={css({ display: 'flex', flexDirection: 'column', gap: '1' })}>
        <SettingRow
          label={t(`pages.telegram.botMessagesLabel.${host}`)}
          description={enabled ? t('pages.telegram.botMessagesOn') : t('pages.telegram.botMessagesOff')}
        >
          {({ id, describedBy }) => (
            <Switch
              id={id}
              aria-describedby={describedBy}
              checked={enabled}
              onCheckedChange={(next) => setEnabled(next)}
              disabled={save.isPending}
            />
          )}
        </SettingRow>
        {saved === active ? null : (
          <p role="status" className={css({ margin: '0', textStyle: 'small', color: 'warning-text' })}>
            {t('pages.telegram.bucketRunning', { value: active ? t('common.enabled') : t('common.disabled') })}
          </p>
        )}
      </div>
      <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
        <Button type="submit" disabled={!changed} loading={save.isPending} loadingLabel={t('pages.telegram.saving')}>
          {t('pages.telegram.bucketSave')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          color="secondary"
          disabled={!changed || save.isPending}
          onClick={() => {
            save.reset();
            setEnabled(saved);
          }}
        >
          {t('pages.telegram.bucketDiscard')}
        </Button>
        <span role="status" className={css({ color: 'text-muted' })}>
          {changed ? t('pages.telegram.bucketPending', { count: 1 }) : t('pages.telegram.bucketUnchanged')}
        </span>
      </div>
      {save.isError ? (
        <p role="alert" className={css({ margin: '0', color: 'error-fg', overflowWrap: 'anywhere' })}>
          {errorMessage(save.error)}
        </p>
      ) : null}
    </form>
  );
}
