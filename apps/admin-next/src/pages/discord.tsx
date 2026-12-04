import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, KvList, ListPageHeader, TimeText } from '@/components/business';
import { Panel } from '@/components/layout/panel';
import { AppLink } from '@/components/router-links';
import {
  initialSecretDraft,
  type SecretDraft,
  SecretField,
  secretValueOf,
} from '@/components/secret-input/secret-field.tsx';
import { BucketTimingPanel } from '@/components/telegram/bucket-timing.tsx';
import { BotIdentity, ConnectionStatusBadge } from '@/components/telegram/telegram-status.tsx';
import type { DiscordConnectionState, DiscordView } from '@/lib/api/discord.ts';
import { putDiscord } from '@/lib/api/discord.ts';
import { errorMessage } from '@/lib/errors';
import { discordQuery, keychainQuery } from '@/lib/queries';
import { toast } from '@/lib/toast.ts';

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
  const queryClient = useQueryClient();
  const keychain = useQuery(keychainQuery);
  const entries = (keychain.data?.entries ?? []).map((entry) => entry.name);
  const [tokenDraft, setTokenDraft] = useState<SecretDraft>(() =>
    initialSecretDraft(view.token_source ?? null, 'discord'),
  );
  const [clearOpen, setClearOpen] = useState(false);

  const refresh = async (): Promise<void> => {
    await Promise.all(
      ['discord', 'warnings', 'overview', 'config-status'].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] }),
      ),
    );
  };

  const save = useMutation({
    mutationFn: (revision: string) => putDiscord(secretValueOf(tokenDraft, 'discord'), revision),
    onSuccess: async () => {
      setTokenDraft(initialSecretDraft(view.token_source ?? null, 'discord'));
      toast.success(t('pages.discord.saved'));
      await refresh();
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      // A revision conflict means this view's If-Match is stale; refetch so the
      // next attempt is built on the file that is actually on disk.
      void queryClient.invalidateQueries({ queryKey: ['discord'] });
    },
  });

  const clear = useMutation({
    mutationFn: (revision: string) => putDiscord(null, revision),
    onSuccess: async () => {
      setClearOpen(false);
      toast.success(t('pages.discord.cleared'));
      await refresh();
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      void queryClient.invalidateQueries({ queryKey: ['discord'] });
    },
  });

  const pending = save.isPending || clear.isPending;
  // `null` (leave the field alone) must not submit; only a real input does.
  const submittedToken = secretValueOf(tokenDraft, 'discord');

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

      <Panel
        title={t('pages.discord.tokenTitle')}
        description={view.token_configured ? t('pages.discord.tokenConfigured') : t('pages.discord.tokenMissing')}
      >
        <form
          noValidate
          className={css({ display: 'flex', flexDirection: 'column', gap: '4', maxWidth: '480px' })}
          onSubmit={(event) => {
            event.preventDefault();
            if (submittedToken !== null && !pending) {
              save.mutate(view.revision);
            }
          }}
        >
          {view.discord_section_present ? null : (
            <p className={css({ margin: '0', color: 'text-muted' })}>{t('pages.discord.sectionMissing')}</p>
          )}
          <SecretField
            label={t('pages.discord.tokenLabel')}
            draft={tokenDraft}
            source={view.token_source ?? null}
            entries={entries}
            suggestedName="discord"
            disabled={pending}
            onChange={setTokenDraft}
            idPrefix="discord-token"
          />
          <div
            className={css({
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '2',
              marginBlockStart: '2',
            })}
          >
            <Button
              type="submit"
              disabled={submittedToken === null || clear.isPending}
              loading={save.isPending}
              loadingLabel={t('pages.discord.saving')}
            >
              {t('pages.discord.save')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              color="error"
              disabled={!view.token_configured || pending}
              onClick={() => {
                clear.reset();
                setClearOpen(true);
              }}
            >
              {t('pages.discord.clear')}
            </Button>
          </div>
        </form>
      </Panel>

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(open) => {
          if (!open && !clear.isPending) {
            setClearOpen(false);
          }
        }}
        title={t('pages.discord.clearTitle')}
        description={t('pages.discord.clearDescription')}
        confirmText={t('pages.discord.clearConfirm')}
        destructive
        pending={clear.isPending}
        error={clear.isError ? errorMessage(clear.error) : null}
        onConfirm={() => clear.mutate(view.revision)}
      />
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
