import { useQuery } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { KvList, ListPageHeader, TimeText } from '@/components/business';
import { Panel } from '@/components/layout/panel';
import { BotMessagesPanel } from '@/components/telegram/bot-messages.tsx';
import { BucketTimingPanel } from '@/components/telegram/bucket-timing.tsx';
import { TokenPanel } from '@/components/telegram/token-panel.tsx';
import { TriggerKeywordsPanel } from '@/components/telegram/trigger-keywords.tsx';
import { BotIdentity, ConnectionStatusBadge, TelegramStatusReason } from '@/components/telegram/telegram-status.tsx';
import type { TelegramView } from '@/lib/api/telegram.ts';
import { errorMessage } from '@/lib/errors';
import { telegramQuery } from '@/lib/queries';

function TelegramSettings({ view }: { readonly view: TelegramView }): ReactElement {
  const { t } = useTranslation();
  return (
    <>
      <Panel title={t('pages.telegram.connectionTitle')}>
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
      </Panel>
      <TokenPanel host="telegram" view={view} sectionPresent={view.telegram_section_present} />
    </>
  );
}

export default function TelegramPage(): ReactElement {
  const { t } = useTranslation();
  const query = useQuery(telegramQuery);

  return (
    <div className={css({ maxWidth: '768px', marginInline: 'auto', '& > * + *': { marginBlockStart: '6' } })}>
      <ListPageHeader title={t('pages.telegram.title')} description={t('pages.telegram.description')} />
      {query.isPending ? <p className={css({ margin: '0', color: 'text-muted' })}>{t('common.loading')}</p> : null}
      {!query.isPending && query.data === undefined ? (
        <Alert
          tone="error"
          title={t('pages.telegram.readFailed')}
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
            <Alert tone="error" title={t('pages.telegram.readFailed')}>
              {errorMessage(query.error)}
            </Alert>
          ) : null}
          <TelegramSettings view={query.data} />
          <BucketTimingPanel view={query.data} host="telegram" />
          <TriggerKeywordsPanel view={query.data} host="telegram" />
          <BotMessagesPanel view={query.data} host="telegram" />
        </>
      )}
    </div>
  );
}
