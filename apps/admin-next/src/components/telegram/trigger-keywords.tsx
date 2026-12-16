import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Panel } from '@/components/layout/panel';
import { TriggerKeywordsEditor } from '@/components/trigger-keywords';
import type { ConnectionApplySummary, ConnectionViewBase } from '@/lib/api/connection.ts';
import { putDiscordTriggerKeywords } from '@/lib/api/discord.ts';
import { putTelegramTriggerKeywords } from '@/lib/api/telegram.ts';
import { errorMessage } from '@/lib/errors';
import type { ChatHost } from '@/lib/host.ts';
import { isConfigConflict } from '@/lib/model-manager';
import { keywordsWithPending, sameKeywordList, snapshotUpdate } from '@/lib/trigger-keywords';
import { discordQuery, telegramQuery } from '@/lib/queries';
import { useProviderWrite } from '@/lib/use-provider-write';

/** Each host's own endpoint and cache entry; the form below is the same for both. */
const HOST_TRIGGER_KEYWORDS = {
  telegram: { put: putTelegramTriggerKeywords, queryKey: telegramQuery.queryKey },
  discord: { put: putDiscordTriggerKeywords, queryKey: discordQuery.queryKey },
} as const;

function useTriggerKeywordsSave(host: ChatHost) {
  const queryClient = useQueryClient();
  const write = useProviderWrite();
  const { put, queryKey } = HOST_TRIGGER_KEYWORDS[host];
  return useMutation<
    ConnectionViewBase<string> & { readonly apply: ConnectionApplySummary },
    Error,
    { readonly keywords: readonly string[]; readonly revision: string }
  >({
    mutationFn: ({ keywords, revision }) => put(keywords, revision),
    onSuccess: ({ apply, ...view }) => {
      // PUT answers without the session-only token_source; merge over the cached
      // GET so the Token panel does not lose its source until the refetch lands.
      queryClient.setQueryData(queryKey as readonly string[], (previous: unknown) =>
        previous !== null && typeof previous === 'object' ? { ...previous, ...view } : view,
      );
      write.succeeded(apply);
    },
    onError: (error) => {
      // write.failed already invalidates every connection query, including a
      // revision conflict whose If-Match is stale.
      write.failed(error);
    },
  });
}

/**
 * The global participation trigger keywords of one host. Saving is hot: the
 * next participation lookup and direct-trigger check use the new list.
 */
export function TriggerKeywordsPanel({
  view,
  host,
}: {
  readonly view: ConnectionViewBase<string>;
  readonly host: ChatHost;
}): ReactElement {
  const { t } = useTranslation();
  const save = useTriggerKeywordsSave(host);
  const saved = view.trigger_keywords.saved;
  const description =
    host === 'discord'
      ? t('pages.telegram.triggerKeywordsDescriptionDiscord')
      : t('pages.telegram.triggerKeywordsDescription');
  return (
    <Panel title={t('pages.telegram.triggerKeywordsTitle')} description={description}>
      <TriggerKeywordsForm revision={view.revision} saved={saved} active={view.trigger_keywords.active} save={save} />
    </Panel>
  );
}

function TriggerKeywordsForm({
  revision,
  saved,
  active,
  save,
}: {
  readonly revision: string;
  readonly saved: readonly string[];
  readonly active: readonly string[];
  readonly save: ReturnType<typeof useTriggerKeywordsSave>;
}): ReactElement {
  const { t } = useTranslation();
  const [baseline, setBaseline] = useState({ saved, revision });
  const [superseded, setSuperseded] = useState<string | null>(null);
  const [keywords, setKeywords] = useState<readonly string[]>(saved);
  const [draft, setDraft] = useState('');
  const pendingKeywords = keywordsWithPending(keywords, draft);
  const dirty = !sameKeywordList(pendingKeywords, baseline.saved);
  const canDiscard = dirty || draft !== '';
  // A poll or conflict refetch may move `saved`; follow it only while the form
  // has no effective local edits and no pending input, so unsaved chips and
  // typing survive. Pre-save props already superseded by our own save are skipped.
  const snapshot = snapshotUpdate({ saved, revision, baseline, dirty, draft, superseded });
  if (snapshot.superseded !== superseded) {
    setSuperseded(snapshot.superseded);
  }
  if (snapshot.adopt) {
    const savedChanged = !sameKeywordList(saved, baseline.saved);
    setBaseline({ saved, revision });
    if (savedChanged) {
      setKeywords(saved);
      setDraft('');
    }
  }
  const separator = t('common.separator');
  const activeText = active.length === 0 ? t('pages.telegram.triggerKeywordsNone') : active.join(separator || ', ');

  return (
    <form
      noValidate
      className={css({ display: 'flex', flexDirection: 'column', gap: '5' })}
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && !save.isPending) {
          save.mutate(
            { keywords: pendingKeywords, revision: baseline.revision },
            {
              onSuccess: (result) => {
                const nextSaved = result.trigger_keywords.saved;
                setSuperseded(revision);
                setBaseline({ saved: nextSaved, revision: result.revision });
                setKeywords(nextSaved);
                setDraft('');
              },
            },
          );
        }
      }}
    >
      <fieldset
        disabled={save.isPending}
        className={css({
          display: 'flex',
          flexDirection: 'column',
          gap: '4',
          minWidth: '0',
          margin: '0',
          padding: '0',
          border: '0',
        })}
      >
        <TriggerKeywordsEditor
          label={t('pages.telegram.triggerKeywordsLabel')}
          help={t('pages.telegram.triggerKeywordsHelp')}
          keywords={keywords}
          draft={draft}
          placeholder={t('pages.telegram.triggerKeywordsPlaceholder')}
          addLabel={t('pages.telegram.triggerKeywordsAdd')}
          emptyText={t('pages.telegram.triggerKeywordsEmpty')}
          disabled={save.isPending}
          onDraftChange={setDraft}
          onChange={setKeywords}
        />
        {sameKeywordList(saved, active) ? null : (
          <p role="status" className={css({ margin: '0', textStyle: 'small', color: 'warning-text' })}>
            {t('pages.telegram.bucketRunning', { value: activeText })}
          </p>
        )}
      </fieldset>
      <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
        <Button type="submit" disabled={!dirty} loading={save.isPending} loadingLabel={t('pages.telegram.saving')}>
          {t('pages.telegram.bucketSave')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          color="secondary"
          disabled={!canDiscard || save.isPending}
          onClick={() => {
            save.reset();
            setSuperseded(null);
            setBaseline({ saved, revision });
            setKeywords(saved);
            setDraft('');
          }}
        >
          {t('pages.telegram.bucketDiscard')}
        </Button>
        <span role="status" className={css({ color: 'text-muted' })}>
          {dirty ? t('pages.telegram.bucketPending', { count: 1 }) : t('pages.telegram.bucketUnchanged')}
        </span>
      </div>
      {save.isError ? (
        <p role="alert" className={css({ margin: '0', color: 'error-fg', overflowWrap: 'anywhere' })}>
          {isConfigConflict(save.error) ? t('pages.telegram.triggerKeywordsConflict') : errorMessage(save.error)}
        </p>
      ) : null}
    </form>
  );
}
