import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { MonoValue, ToneBadge } from '@/components/business';
import type { ConnectionBot, ConnectionStatus } from '@/lib/api/connection.ts';
import type { TelegramConnectionState } from '@/lib/api/telegram.ts';

const STATUS_TONE: Record<ConnectionStatus, 'success' | 'warning' | 'danger' | 'neutral'> = {
  connected: 'success',
  network_error: 'warning',
  config_error: 'danger',
  disabled: 'neutral',
};

/** The status label is shared by both hosts' settings pages and the overview card. */
export function ConnectionStatusBadge({
  state,
}: {
  readonly state: { readonly status: ConnectionStatus };
}): ReactElement {
  const { t } = useTranslation();
  return <ToneBadge tone={STATUS_TONE[state.status]}>{t(`pages.telegram.status.${state.status}`)}</ToneBadge>;
}

/** A config error's reason is the actionable half; other states have no extra label. */
export function TelegramStatusReason({ state }: { readonly state: TelegramConnectionState }): ReactElement | null {
  const { t } = useTranslation();
  if (state.status !== 'config_error') {
    return null;
  }
  return (
    <span className={css({ textStyle: 'body', color: 'text-muted' })}>
      {t(`pages.telegram.reason.${state.reason}`)}
    </span>
  );
}

/** `@name` when the host reported one, the numeric id while only that is known. */
export function botLabel(bot: ConnectionBot): string {
  return bot.username === null ? bot.id : `@${bot.username}`;
}

/** The bot a connection runs as: its `@name` and id, or a note that no identity has been seen yet. */
export function BotIdentity({ bot }: { readonly bot: ConnectionBot | undefined }): ReactElement {
  const { t } = useTranslation();
  if (bot === undefined) {
    return <span className={css({ textStyle: 'body', color: 'text-muted' })}>{t('pages.telegram.noBot')}</span>;
  }
  return (
    <span className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2' })}>
      <MonoValue value={botLabel(bot)} />
      {bot.username === null ? null : (
        <span className={css({ textStyle: 'small', color: 'text-muted' })}>{bot.id}</span>
      )}
    </span>
  );
}
