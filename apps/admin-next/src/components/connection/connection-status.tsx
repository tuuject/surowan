import { Alert } from '@tuuject/koi-react/alert';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { KvList, TimeText } from '@/components/business';
import { AppLink } from '@/components/router-links';
import { BotIdentity, ConnectionStatusBadge, TelegramStatusReason } from '@/components/telegram/telegram-status.tsx';
import type { DiscordConnectionState, DiscordView } from '@/lib/api/discord.ts';
import type { TelegramView } from '@/lib/api/telegram.ts';

export function TelegramConnectionStatus({ view }: { readonly view: TelegramView }): ReactElement {
  const { t } = useTranslation();
  return (
    <KvList
      items={[
        {
          label: t('pages.telegram.fieldStatus'),
          value: (
            <span className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
              <ConnectionStatusBadge state={view.status} />
              <TelegramStatusReason state={view.status} />
            </span>
          ),
        },
        {
          label: t('pages.telegram.fieldSince'),
          value: <TimeText value={view.status.since} />,
        },
        { label: t('pages.telegram.fieldBot'), value: <BotIdentity bot={view.status.bot} /> },
      ]}
    />
  );
}

function DiscordStatusGuide({ state }: { readonly state: DiscordConnectionState }): ReactElement | null {
  const { t } = useTranslation();
  switch (state.status) {
    case 'connected':
      return null;
    case 'disabled':
      return <p className={css({ margin: '0', color: 'text-muted' })}>{t('pages.discord.guide.disabled')}</p>;
    case 'network_error':
      return (
        <Alert tone="warning" title={t('pages.discord.guide.networkErrorTitle')}>
          {t('pages.discord.guide.networkError')}
        </Alert>
      );
    case 'config_error':
      return (
        <Alert tone="error" title={t(`pages.discord.guide.${state.reason}Title`)}>
          {t(`pages.discord.guide.${state.reason}`)}
        </Alert>
      );
  }
}

export function DiscordConnectionStatus({ view }: { readonly view: DiscordView }): ReactElement {
  const { t } = useTranslation();
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
      <KvList
        items={[
          {
            label: t('pages.discord.fieldStatus'),
            // The guide below names what is wrong, so the one-line reason is not repeated beside the badge.
            value: <ConnectionStatusBadge state={view.status} />,
          },
          { label: t('pages.discord.fieldSince'), value: <TimeText value={view.status.since} /> },
          { label: t('pages.discord.fieldBot'), value: <BotIdentity bot={view.status.bot} /> },
        ]}
      />
      <DiscordStatusGuide state={view.status} />
      <p className={css({ margin: '0' })}>
        <AppLink to="/chats" search={{ host: 'discord' }}>
          {t('pages.discord.manageChats')}
        </AppLink>
      </p>
    </div>
  );
}
