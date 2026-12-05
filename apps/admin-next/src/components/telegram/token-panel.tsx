import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/business';
import { Panel } from '@/components/layout/panel';
import { SecretField } from '@/components/secret-input/secret-field.tsx';
import type { ConnectionApplySummary, ConnectionViewBase } from '@/lib/api/connection.ts';
import { putDiscord } from '@/lib/api/discord.ts';
import type { SecretInput } from '@/lib/api/keychain.ts';
import { putTelegram } from '@/lib/api/telegram.ts';
import { errorMessage } from '@/lib/errors';
import type { ChatHost } from '@/lib/host.ts';
import { keychainQuery } from '@/lib/queries';
import { initialSecretDraft, namesCurrentEntry, type SecretDraft, secretValueOf } from '@/lib/secret-draft.ts';
import { toast } from '@/lib/toast.ts';

type TokenWrite = (
  token: SecretInput | null,
  revision: string,
) => Promise<ConnectionViewBase<string> & { readonly apply: ConnectionApplySummary }>;

/** Each host's own endpoint; the token form and its copy are the same for both. */
const HOST_TOKEN: Record<ChatHost, TokenWrite> = {
  telegram: putTelegram,
  discord: putDiscord,
};

/**
 * The bot token card of a host's connection page, and the confirmation that
 * clears it. The token is a secret, so the mutations are dropped from the
 * mutation cache as soon as they settle (`gcTime: 0`): the request variables
 * carry the plaintext.
 *
 * Saving the entry the token already comes from changes nothing in the file, but
 * while the connection is stopped by a configuration error it is the retry
 * (the server hands the unchanged token to the connection manager once), so the
 * form lets that save through only then.
 */
export function TokenPanel({
  host,
  view,
  sectionPresent,
}: {
  readonly host: ChatHost;
  readonly view: ConnectionViewBase<string>;
  /** Whether the host's section exists in the configuration file; saving a token creates it. */
  readonly sectionPresent: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const keychain = useQuery(keychainQuery);
  const entries = (keychain.data?.entries ?? []).map((entry) => entry.name);
  const source = view.token_source ?? null;
  const [tokenDraft, setTokenDraft] = useState<SecretDraft>(() => initialSecretDraft(source, host));
  const [clearOpen, setClearOpen] = useState(false);
  // The revision the clear confirmation was opened on: a poll while the dialog is open must not
  // turn "clear the token I was looking at" into "clear whatever is saved now".
  const [clearRevision, setClearRevision] = useState(view.revision);
  const put = HOST_TOKEN[host];

  const refresh = async (): Promise<void> => {
    await Promise.all(
      [host, 'warnings', 'overview', 'config-status'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
    );
  };

  const save = useMutation({
    mutationFn: ({ token, revision }: { readonly token: SecretInput; readonly revision: string }) =>
      put(token, revision),
    gcTime: 0,
    onSuccess: async (result) => {
      // From what was written, not from the view the form was rendered with: a token that moved from
      // an environment variable to the keychain must not bring the old source's draft back.
      setTokenDraft(initialSecretDraft(result.token_source ?? null, host));
      toast.success(t(`pages.${host}.saved`));
      await refresh();
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      // A revision conflict means this view's If-Match is stale; refetch so the
      // next attempt is built on the file that is actually on disk.
      void queryClient.invalidateQueries({ queryKey: [host] });
    },
  });

  const clear = useMutation({
    mutationFn: (revision: string) => put(null, revision),
    gcTime: 0,
    onSuccess: async (result) => {
      setClearOpen(false);
      setTokenDraft(initialSecretDraft(result.token_source ?? null, host));
      toast.success(t(`pages.${host}.cleared`));
      await refresh();
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      void queryClient.invalidateQueries({ queryKey: [host] });
    },
  });

  const pending = save.isPending || clear.isPending;
  // `null` (leave the field alone) must not submit; only a real input does.
  const submittedToken = secretValueOf(tokenDraft, host);
  const retry = view.status.status === 'config_error';
  const savable = submittedToken !== null && (retry || !namesCurrentEntry(tokenDraft, source));

  return (
    <>
      <Panel
        title={t(`pages.${host}.tokenTitle`)}
        description={view.token_configured ? t(`pages.${host}.tokenConfigured`) : t(`pages.${host}.tokenMissing`)}
      >
        <form
          noValidate
          className={css({ display: 'flex', flexDirection: 'column', gap: '4', maxWidth: '480px' })}
          onSubmit={(event) => {
            event.preventDefault();
            if (submittedToken !== null && savable && !pending) {
              save.mutate({ token: submittedToken, revision: view.revision });
            }
          }}
        >
          {sectionPresent ? null : (
            <p className={css({ margin: '0', color: 'text-muted' })}>{t(`pages.${host}.sectionMissing`)}</p>
          )}
          <SecretField
            label={t(`pages.${host}.tokenLabel`)}
            draft={tokenDraft}
            source={source}
            entries={entries}
            suggestedName={host}
            disabled={pending}
            onChange={setTokenDraft}
            idPrefix={`${host}-token`}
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
              disabled={!savable || clear.isPending}
              loading={save.isPending}
              loadingLabel={t(`pages.${host}.saving`)}
            >
              {t(`pages.${host}.save`)}
            </Button>
            <Button
              type="button"
              variant="ghost"
              color="error"
              disabled={!view.token_configured || pending}
              onClick={() => {
                clear.reset();
                setClearRevision(view.revision);
                setClearOpen(true);
              }}
            >
              {t(`pages.${host}.clear`)}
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
        title={t(`pages.${host}.clearTitle`)}
        description={t(`pages.${host}.clearDescription`)}
        confirmText={t(`pages.${host}.clearConfirm`)}
        destructive
        pending={clear.isPending}
        error={clear.isError ? errorMessage(clear.error) : null}
        onConfirm={() => clear.mutate(clearRevision)}
      />
    </>
  );
}
