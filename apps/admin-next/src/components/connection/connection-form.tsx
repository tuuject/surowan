import { useQuery } from '@tanstack/react-query';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, FormActionBar } from '@/components/business';
import { PageSection, SectionedPage, SectionMarks } from '@/components/sectioned-page';
import type { DiscordView } from '@/lib/api/discord.ts';
import type { TelegramView } from '@/lib/api/telegram.ts';
import {
  baselineOf,
  type ConnectionBaseline,
  type ConnectionDraft,
  connectionSnapshotUpdate,
  freshDraftOf,
  parseConnectionDraft,
} from '@/lib/connection-form.ts';
import { errorMessage } from '@/lib/errors';
import type { ChatHost } from '@/lib/host.ts';
import { isConfigConflict } from '@/lib/model-manager';
import { keychainQuery } from '@/lib/queries';
import type { ConnectionSave } from '@/lib/use-connection-save.ts';
import {
  ConnectionBotMessagesSection,
  ConnectionBucketTimingSection,
  ConnectionTokenSection,
  ConnectionTriggerKeywordsSection,
} from './connection-sections.tsx';
import { DiscordConnectionStatus, TelegramConnectionStatus } from './connection-status.tsx';

/** One whole connection page: status, token, batch timing, trigger keywords and other bots. */
export function ConnectionForm({
  host,
  view,
  save,
}: {
  readonly host: ChatHost;
  readonly view: TelegramView | DiscordView;
  readonly save: ConnectionSave;
}): ReactElement {
  const { t } = useTranslation();
  const formId = useId();
  const keychain = useQuery(keychainQuery);
  const entries = (keychain.data?.entries ?? []).map((entry) => entry.name);
  const [state, setState] = useState<{ readonly baseline: ConnectionBaseline; readonly draft: ConnectionDraft }>(() => {
    const baseline = baselineOf(view);
    return { baseline, draft: freshDraftOf(baseline, host) };
  });
  const [superseded, setSuperseded] = useState<string | null>(null);
  const [handledSaveId, setHandledSaveId] = useState<number | null>(null);
  const [handledCommittedId, setHandledCommittedId] = useState<number | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const recoveryNeeded = save.recoveryNeeded;
  const { baseline, draft } = state;
  const availableEntries = keychain.data === undefined ? undefined : entries;
  const selectableEntries =
    draft.token.mode === 'entry' && draft.token.entry.length > 0 && !entries.includes(draft.token.entry)
      ? [...entries, draft.token.entry]
      : entries;
  const parsed = parseConnectionDraft({
    host,
    baseline,
    draft,
    configError: view.status.status === 'config_error',
    ...(availableEntries === undefined ? {} : { availableEntries }),
  });

  // A successful save resets to the response's view and ignores still-rendered
  // pre-save props until a different revision arrives. Polls refresh a clean
  // form's baseline/draft but never drop unsaved edits.
  if (save.committed !== null && save.committed.id !== handledCommittedId) {
    setHandledCommittedId(save.committed.id);
    const next = baselineOf(save.committed.view);
    setState({ baseline: next, draft: freshDraftOf(next, host) });
    setSuperseded(save.committed.supersededRevision);
    setConfirmClear(false);
  } else if (save.saved !== null && save.saved.id !== handledSaveId) {
    setHandledSaveId(save.saved.id);
    const next = baselineOf(save.saved.view);
    setState({ baseline: next, draft: freshDraftOf(next, host) });
    setSuperseded(save.saved.supersededRevision);
    setConfirmClear(false);
  } else {
    const incoming = baselineOf(view);
    const snapshot = connectionSnapshotUpdate({
      incoming,
      baseline,
      superseded,
      clean: parsed.adoptable,
    });
    if (snapshot.superseded !== superseded) {
      setSuperseded(snapshot.superseded);
    }
    if (snapshot.adopt) {
      setState({ baseline: incoming, draft: freshDraftOf(incoming, host) });
    }
  }

  const updateDraft = (patch: Partial<ConnectionDraft>): void => {
    setState((previous) => ({ ...previous, draft: { ...previous.draft, ...patch } }));
  };

  const sendSave = (onSettled?: () => void): void => {
    if (reloading || recoveryNeeded || parsed.changeCount === 0 || parsed.invalid || save.isBusy()) {
      return;
    }
    setReloadError(null);
    save.mutate(
      {
        patch: parsed.changes,
        revision: baseline.revision,
        supersededRevision: view.revision,
      },
      onSettled === undefined ? {} : { onSettled },
    );
  };

  const conflict = save.isError && !recoveryNeeded && isConfigConflict(save.error);
  const otherPendingChanges = parsed.changeCount - (parsed.tokenRemoval ? 1 : 0);
  const actionError = (): string | null => {
    if (reloadError !== null) {
      const failed = t('connection.reloadFailed', { message: reloadError });
      return recoveryNeeded ? `${t('connection.recoveryNeeded')} ${failed}` : failed;
    }
    if (recoveryNeeded) {
      return t('connection.recoveryNeeded');
    }
    if (conflict) {
      return t('connection.conflict');
    }
    return save.isError ? errorMessage(save.error) : null;
  };
  const handleDiscard = (): void => {
    if (save.isBusy() || reloading) {
      return;
    }
    if (!conflict && !recoveryNeeded) {
      if (!save.reset()) {
        return;
      }
      setConfirmClear(false);
      setReloadError(null);
      const next = baselineOf(view);
      setState({ baseline: next, draft: freshDraftOf(next, host) });
      setSuperseded(null);
      return;
    }
    setReloading(true);
    setReloadError(null);
    void save
      .reloadLatest()
      .then((result) => {
        if (!result.ok) {
          setReloadError(errorMessage(result.error));
          return;
        }
        if (recoveryNeeded) {
          save.clearRecovery();
        } else if (!save.reset()) {
          return;
        }
        setConfirmClear(false);
        const next = baselineOf(result.view);
        setState({ baseline: next, draft: freshDraftOf(next, host) });
        setSuperseded(view.revision);
      })
      .finally(() => setReloading(false));
  };
  const status = parsed.invalid
    ? t('connection.invalid')
    : parsed.changeCount === 0
      ? t('connection.unchanged')
      : t('connection.pending', { count: parsed.changeCount });

  // Only the marks: the titles are registered by each PageSection, so they are defined in one place.
  const sectionMarks = (id: string): { readonly invalid: boolean; readonly changed: boolean } =>
    id === 'connection'
      ? { invalid: false, changed: false }
      : (parsed.sections[id as keyof typeof parsed.sections] ?? { invalid: false, changed: false });

  return (
    <>
      <SectionedPage
        renderNavEnd={(id) => {
          const { invalid, changed } = sectionMarks(id);
          return (
            <SectionMarks
              invalid={invalid}
              changed={changed}
              labels={{ invalid: t('sectionedPage.marks.invalid'), changed: t('sectionedPage.marks.changed') }}
            />
          );
        }}
        actionBar={
          <FormActionBar
            // During a recovery the edits are already in the file; only the read-back is missing.
            unsaved={parsed.unsaved && !recoveryNeeded}
            leave={save.leave}
            form={formId}
            status={status}
            statusId="connection-form-status"
            error={actionError()}
            submitLabel={t('connection.save')}
            submittingLabel={t('connection.saving')}
            submitting={save.isPending}
            submitDisabled={parsed.changeCount === 0 || parsed.invalid || save.isPending || reloading || recoveryNeeded}
            discardLabel={recoveryNeeded ? t('common.reload') : t('connection.discard')}
            discardDisabled={
              save.isPending || reloading || (!recoveryNeeded && !conflict && !parsed.discardable && !save.isError)
            }
            onDiscard={handleDiscard}
          />
        }
      >
        <form
          id={formId}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (parsed.changeCount === 0 || parsed.invalid || save.isBusy() || reloading || recoveryNeeded) {
              return;
            }
            if (parsed.tokenRemoval) {
              setConfirmClear(true);
              return;
            }
            sendSave();
          }}
        >
          <fieldset
            disabled={save.isPending || reloading || recoveryNeeded}
            className={css({
              minWidth: '0',
              margin: '0',
              padding: '0',
              border: '0',
              '& > * + *': { marginBlockStart: '6' },
            })}
          >
            <PageSection id="connection" title={t(`pages.${host}.connectionTitle`)}>
              {host === 'telegram' ? (
                <TelegramConnectionStatus view={view as TelegramView} />
              ) : (
                <DiscordConnectionStatus view={view as DiscordView} />
              )}
            </PageSection>

            <ConnectionTokenSection
              host={host}
              baseline={baseline}
              draft={draft}
              errors={parsed.errors.token}
              entries={selectableEntries}
              savePending={save.isPending || recoveryNeeded}
              refreshingEntries={keychain.isFetching}
              onTokenChange={(token) => updateDraft({ token })}
              onTokenRemoveChange={(tokenRemove) => updateDraft({ tokenRemove })}
              onRefreshEntries={() => void keychain.refetch()}
            />

            <ConnectionBucketTimingSection
              view={view}
              draft={draft.bucketTiming}
              errors={parsed.errors.bucketTiming}
              savePending={save.isPending}
              onChange={(key, text) =>
                setState((previous) => ({
                  ...previous,
                  draft: {
                    ...previous.draft,
                    bucketTiming: { ...previous.draft.bucketTiming, [key]: text },
                  },
                }))
              }
            />

            <ConnectionTriggerKeywordsSection
              host={host}
              view={view}
              draft={draft}
              savePending={save.isPending}
              onKeywordsChange={(triggerKeywords) => updateDraft({ triggerKeywords })}
              onKeywordInputChange={(keywordInput) => updateDraft({ keywordInput })}
            />

            <ConnectionBotMessagesSection
              host={host}
              view={view}
              draft={draft}
              savePending={save.isPending}
              onChange={(processBotMessages) => updateDraft({ processBotMessages })}
            />
          </fieldset>
        </form>
      </SectionedPage>

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={(open) => {
          if (!open && save.isPending) {
            return;
          }
          setConfirmClear(open);
        }}
        title={t(`pages.${host}.clearTitle`)}
        description={
          otherPendingChanges > 0
            ? t('connection.token.clearWithChanges', { count: otherPendingChanges })
            : t(`pages.${host}.clearDescription`)
        }
        confirmText={t(`pages.${host}.clearConfirm`)}
        destructive
        pending={save.isPending}
        error={null}
        onConfirm={() => sendSave(() => setConfirmClear(false))}
      />
    </>
  );
}
