import { useQuery } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { ListPageHeader } from '@/components/business';
import { ConnectionForm } from '@/components/connection/connection-form.tsx';
import { errorMessage } from '@/lib/errors';
import { discordQuery } from '@/lib/queries';
import { useConnectionSave } from '@/lib/use-connection-save.ts';

export default function DiscordPage(): ReactElement {
  const { t } = useTranslation();
  const query = useQuery(discordQuery);
  const save = useConnectionSave('discord');

  return (
    <div className={css({ maxWidth: '960px', marginInline: 'auto', '& > * + *': { marginBlockStart: '6' } })}>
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
          <ConnectionForm host="discord" view={query.data} save={save} />
        </>
      )}
    </div>
  );
}
