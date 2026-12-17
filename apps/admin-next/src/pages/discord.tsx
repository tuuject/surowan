import { useQuery } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { KvList, ListPageHeader, TimeText } from '@/components/business';
import { Panel } from '@/components/layout/panel';
import { AppLink } from '@/components/router-links';
import { BotMessagesPanel } from '@/components/telegram/bot-messages.tsx';
import { BucketTimingPanel } from '@/components/telegram/bucket-timing.tsx';
import { TokenPanel } from '@/components/telegram/token-panel.tsx';
import { TriggerKeywordsPanel } from '@/components/telegram/trigger-keywords.tsx';
import { BotIdentity, ConnectionStatusBadge } from '@/components/telegram/telegram-status.tsx';
import type { DiscordConnectionState, DiscordView } from '@/lib/api/discord.ts';
import { errorMessage } from '@/lib/errors';
import { discordQuery } from '@/lib/queries';

/**
 * What the operator has to do about a connection that is not healthy, beyond the
 * one-line reason. A rejected token, an unreadable source and a refused session
 * are fixed in the token form below; the Message Content switch lives in the
 * Developer Portal, so that error says where.
 */
function StatusGuide({ state }: { readonly state: DiscordConnectionState }): ReactElement | null {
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

function DiscordSettings({ view }: { readonly view: DiscordView }): ReactElement {
  const { t } = useTranslation();
  return (
    <>
      <Panel title={t('pages.discord.connectionTitle')}>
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
          <StatusGuide state={view.status} />
        </div>
      </Panel>
      <TokenPanel host="discord" view={view} sectionPresent={view.discord_section_present} />
    </>
  );
}

export default function DiscordPage(): ReactElement {
  const { t } = useTranslation();
  const query = useQuery(discordQuery);

  return (
    <div className={css({ maxWidth: '768px', marginInline: 'auto', '& > * + *': { marginBlockStart: '6' } })}>
      <ListPageHeader title={t('pages.discord.title')} description={t('pages.discord.description')} />
      {query.isPending ? <p className={css({ margin: '0', color: 'text-muted' })}>{t('common.loading')}</p> : null}
      {!query.isPending && query.data === undefined ? (
        <Alert
          tone="error"
          title={t('pages.discord.readFailed')}
          action={
            <Button size="sm" variant="ghost" color="secondary" onClick={() => void query.refetch()}>
              {t('common.reload')}
            </Button>
          }
        >
          {errorMessage(query.error)}
        </Alert>
      ) : null}
      {query.data === undefined ? null : (
        <>
          {/* A failed poll keeps the form mounted, so a token being typed survives it. */}
          {query.isError ? (
            <Alert tone="error" title={t('pages.discord.readFailed')}>
              {errorMessage(query.error)}
            </Alert>
          ) : null}
          <DiscordSettings view={query.data} />
          <BucketTimingPanel view={query.data} host="discord" />
          <TriggerKeywordsPanel view={query.data} host="discord" />
          <BotMessagesPanel view={query.data} host="discord" />
          <p className={css({ margin: '0' })}>
            <AppLink to="/chats" search={{ host: 'discord' }}>
              {t('pages.discord.manageChats')}
            </AppLink>
          </p>
        </>
      )}
    </div>
  );
}
