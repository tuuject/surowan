import { useQuery } from '@tanstack/react-query';
import { Button } from '@tuuject/koi-react/button';
import { Field } from '@tuuject/koi-react/field';
import { Input } from '@tuuject/koi-react/input';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import { type ReactElement, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, FormActionBar, SettingRow } from '@/components/business';
import { Panel } from '@/components/layout/panel';
import { SecretField } from '@/components/secret-input/secret-field.tsx';
import { SectionNavigation } from '@/components/section-navigation';
import { TriggerKeywordsEditor } from '@/components/trigger-keywords';
import type { DiscordView } from '@/lib/api/discord.ts';
import type { TelegramView } from '@/lib/api/telegram.ts';
import {
  BUCKET_TIMING_MAX_SECONDS,
  type BucketTimingKey,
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
import { sameKeywordList } from '@/lib/trigger-keywords';
import type { ConnectionSave } from '@/lib/use-connection-save.ts';
import { DiscordConnectionStatus, TelegramConnectionStatus } from './connection-status.tsx';

const BUCKET_FIELDS: readonly { readonly key: BucketTimingKey; readonly id: 'window' | 'max' | 'bump' }[] = [
  { key: 'bucket_window_seconds', id: 'window' },
  { key: 'bucket_max_seconds', id: 'max' },
  { key: 'bucket_bump_seconds', id: 'bump' },
];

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
  const keychain = useQuery(keychainQuery);
  const entries = (keychain.data?.entries ?? []).map((entry) => entry.name);
  const [state, setState] = useState<{ readonly baseline: ConnectionBaseline; readonly draft: ConnectionDraft }>(() => {
    const baseline = baselineOf(view);
    return { baseline, draft: freshDraftOf(baseline, host) };
  });
  const [superseded, setSuperseded] = useState<string | null>(null);
  const [handledSaveId, setHandledSaveId] = useState<number | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const submitting = useRef(false);
  const { baseline, draft } = state;
  const parsed = parseConnectionDraft({
    host,
    baseline,
    draft,
    configError: view.status.status === 'config_error',
  });

  // A successful save resets to the response's view and ignores still-rendered
  // pre-save props until a different revision arrives. Polls refresh a clean
  // form's baseline/draft but never drop unsaved edits.
  if (save.saved !== null && save.saved.id !== handledSaveId) {
    setHandledSaveId(save.saved.id);
    const next = baselineOf(save.saved.view);
    setState({ baseline: next, draft: freshDraftOf(next, host) });
    setSuperseded(view.revision);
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
    if (submitting.current || save.isPending || parsed.changeCount === 0 || parsed.invalid) {
      return;
    }
    // The ref blocks a second click that lands before the pending render
    // disables the button (for example a double click on the confirm dialog).
    submitting.current = true;
    save.mutate(
      {
        patch: parsed.changes,
        revision: baseline.revision,
        supersededRevision: view.revision,
      },
      {
        onSettled: () => {
          submitting.current = false;
          onSettled?.();
        },
      },
    );
  };

  const conflict = save.isError && isConfigConflict(save.error);
  const status = parsed.invalid
    ? t('connection.invalid')
    : parsed.changeCount === 0
      ? t('connection.unchanged')
      : t('connection.pending', { count: parsed.changeCount });
  const display = (key: BucketTimingKey, value: number | null): string =>
    value === null && key === 'bucket_max_seconds' ? t('pages.telegram.bucketMaxFollowsWindow') : String(value);
  const keywordsDescription =
    host === 'discord'
      ? t('pages.telegram.triggerKeywordsDescriptionDiscord')
      : t('pages.telegram.triggerKeywordsDescription');
  const activeKeywordsText =
    view.trigger_keywords.active.length === 0
      ? t('pages.telegram.triggerKeywordsNone')
      : view.trigger_keywords.active.join(t('common.separator') || ', ');

  return (
    <>
      <SectionNavigation
        sections={[
          {
            id: 'connection',
            title: t(`pages.${host}.connectionTitle`),
            invalid: false,
            changed: false,
          },
          {
            id: 'token',
            title: t(`pages.${host}.tokenTitle`),
            invalid: parsed.sections.token.invalid,
            changed: parsed.sections.token.changed,
          },
          {
            id: 'bucketTiming',
            title: t('pages.telegram.bucketTitle'),
            invalid: parsed.sections.bucketTiming.invalid,
            changed: parsed.sections.bucketTiming.changed,
          },
          {
            id: 'triggerKeywords',
            title: t('pages.telegram.triggerKeywordsTitle'),
            invalid: parsed.sections.triggerKeywords.invalid,
            changed: parsed.sections.triggerKeywords.changed,
          },
          {
            id: 'botMessages',
            title: t('pages.telegram.botMessagesTitle'),
            invalid: parsed.sections.botMessages.invalid,
            changed: parsed.sections.botMessages.changed,
          },
        ]}
        labels={{
          navigation: t('connection.sections.navigation'),
          jump: t('connection.sections.jump'),
          invalid: t('connection.sections.invalid'),
          changed: t('connection.sections.changed'),
        }}
      >
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (parsed.changeCount === 0 || parsed.invalid || save.isPending) {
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
            disabled={save.isPending}
            className={css({
              minWidth: '0',
              margin: '0',
              padding: '0',
              border: '0',
              '& > * + *': { marginBlockStart: '6' },
            })}
          >
            <div data-form-section="connection">
              <Panel title={t(`pages.${host}.connectionTitle`)} headingTabIndex={-1}>
                {host === 'telegram' ? (
                  <TelegramConnectionStatus view={view as TelegramView} />
                ) : (
                  <DiscordConnectionStatus view={view as DiscordView} />
                )}
              </Panel>
            </div>

            <div data-form-section="token">
              <Panel
                title={t(`pages.${host}.tokenTitle`)}
                description={
                  baseline.tokenConfigured ? t(`pages.${host}.tokenConfigured`) : t(`pages.${host}.tokenMissing`)
                }
                headingTabIndex={-1}
              >
                <div className={css({ display: 'flex', flexDirection: 'column', gap: '4', maxWidth: '480px' })}>
                  {baseline.sectionPresent ? null : (
                    <p className={css({ margin: '0', color: 'text-muted' })}>{t(`pages.${host}.sectionMissing`)}</p>
                  )}
                  {draft.tokenRemove ? (
                    <>
                      <p role="status" className={css({ margin: '0', color: 'text-muted' })}>
                        {t('connection.token.removePlanned')}
                      </p>
                      <div>
                        <Button
                          type="button"
                          variant="ghost"
                          color="secondary"
                          disabled={save.isPending}
                          onClick={() => updateDraft({ tokenRemove: false })}
                        >
                          {t('connection.token.undoRemove')}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <SecretField
                        label={t(`pages.${host}.tokenLabel`)}
                        draft={draft.token}
                        source={baseline.tokenSource}
                        entries={entries}
                        suggestedName={host}
                        disabled={save.isPending}
                        onChange={(token) => updateDraft({ token })}
                        idPrefix={`${host}-token`}
                      />
                      {parsed.errors.token === 'invalidToken' ? (
                        <p role="alert" className={css({ margin: '0', textStyle: 'small', color: 'error-text' })}>
                          {t('connection.token.invalid')}
                        </p>
                      ) : null}
                      {baseline.tokenConfigured ? (
                        <div>
                          <Button
                            type="button"
                            variant="ghost"
                            color="error"
                            disabled={save.isPending}
                            onClick={() => updateDraft({ tokenRemove: true })}
                          >
                            {t(`pages.${host}.clear`)}
                          </Button>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </Panel>
            </div>

            <div data-form-section="bucketTiming">
              <Panel
                title={t('pages.telegram.bucketTitle')}
                description={t('pages.telegram.bucketDescription')}
                headingTabIndex={-1}
              >
                <div className={css({ display: 'flex', flexDirection: 'column', gap: '5' })}>
                  {BUCKET_FIELDS.map(({ key, id }) => {
                    const error = parsed.errors.bucketTiming[key];
                    return (
                      <div key={key} className={css({ display: 'flex', flexDirection: 'column', gap: '1' })}>
                        <Field
                          label={t(`pages.telegram.bucketFields.${id}.label`)}
                          help={t(`pages.telegram.bucketFields.${id}.help`)}
                          error={
                            error === undefined
                              ? undefined
                              : t(`pages.telegram.bucketErrors.${error}`, { max: BUCKET_TIMING_MAX_SECONDS })
                          }
                        >
                          <Input
                            className={css({ maxWidth: '240px' })}
                            inputMode="numeric"
                            placeholder={
                              key === 'bucket_max_seconds' ? t('pages.telegram.bucketMaxFollowsWindow') : undefined
                            }
                            value={draft.bucketTiming[key]}
                            onChange={(event) => {
                              const text = event.target.value;
                              setState((previous) => ({
                                ...previous,
                                draft: {
                                  ...previous.draft,
                                  bucketTiming: { ...previous.draft.bucketTiming, [key]: text },
                                },
                              }));
                            }}
                            dir="ltr"
                          />
                        </Field>
                        {view.bucket_timing.saved[key] === view.bucket_timing.active[key] ? null : (
                          <p role="status" className={css({ margin: '0', textStyle: 'small', color: 'warning-text' })}>
                            {t('pages.telegram.bucketRunning', {
                              value: display(key, view.bucket_timing.active[key]),
                            })}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Panel>
            </div>

            <div data-form-section="triggerKeywords">
              <Panel
                title={t('pages.telegram.triggerKeywordsTitle')}
                description={keywordsDescription}
                headingTabIndex={-1}
              >
                <div className={css({ display: 'flex', flexDirection: 'column', gap: '5', minWidth: '0' })}>
                  <TriggerKeywordsEditor
                    label={t('pages.telegram.triggerKeywordsLabel')}
                    help={t('pages.telegram.triggerKeywordsHelp')}
                    keywords={draft.triggerKeywords}
                    draft={draft.keywordInput}
                    placeholder={t('pages.telegram.triggerKeywordsPlaceholder')}
                    addLabel={t('pages.telegram.triggerKeywordsAdd')}
                    emptyText={t('pages.telegram.triggerKeywordsEmpty')}
                    disabled={save.isPending}
                    onDraftChange={(keywordInput) => updateDraft({ keywordInput })}
                    onChange={(triggerKeywords) => updateDraft({ triggerKeywords })}
                  />
                  {sameKeywordList(view.trigger_keywords.saved, view.trigger_keywords.active) ? null : (
                    <p role="status" className={css({ margin: '0', textStyle: 'small', color: 'warning-text' })}>
                      {t('pages.telegram.bucketRunning', { value: activeKeywordsText })}
                    </p>
                  )}
                </div>
              </Panel>
            </div>

            <div data-form-section="botMessages">
              <Panel
                title={t('pages.telegram.botMessagesTitle')}
                description={t('pages.telegram.botMessagesDescription')}
                headingTabIndex={-1}
              >
                <div className={css({ display: 'flex', flexDirection: 'column', gap: '1' })}>
                  <SettingRow
                    label={t(`pages.telegram.botMessagesLabel.${host}`)}
                    description={
                      draft.processBotMessages ? t('pages.telegram.botMessagesOn') : t('pages.telegram.botMessagesOff')
                    }
                  >
                    {({ id, describedBy }) => (
                      <Switch
                        id={id}
                        aria-describedby={describedBy}
                        checked={draft.processBotMessages}
                        onCheckedChange={(processBotMessages) => updateDraft({ processBotMessages })}
                        disabled={save.isPending}
                      />
                    )}
                  </SettingRow>
                  {view.process_bot_messages.saved === view.process_bot_messages.active ? null : (
                    <p role="status" className={css({ margin: '0', textStyle: 'small', color: 'warning-text' })}>
                      {t('pages.telegram.bucketRunning', {
                        value: view.process_bot_messages.active ? t('common.enabled') : t('common.disabled'),
                      })}
                    </p>
                  )}
                </div>
              </Panel>
            </div>
          </fieldset>

          <FormActionBar
            status={status}
            error={conflict ? t('connection.conflict') : save.isError ? errorMessage(save.error) : null}
            submitLabel={t('connection.save')}
            submittingLabel={t('connection.saving')}
            submitting={save.isPending}
            submitDisabled={parsed.changeCount === 0 || parsed.invalid || save.isPending}
            discardLabel={t('connection.discard')}
            discardDisabled={!parsed.discardable || save.isPending}
            onDiscard={() => {
              save.reset();
              setConfirmClear(false);
              const next = baselineOf(view);
              setState({ baseline: next, draft: freshDraftOf(next, host) });
              setSuperseded(null);
            }}
          />
        </form>
      </SectionNavigation>

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={(open) => {
          if (!open && save.isPending) {
            return;
          }
          setConfirmClear(open);
        }}
        title={t(`pages.${host}.clearTitle`)}
        description={t(`pages.${host}.clearDescription`)}
        confirmText={t(`pages.${host}.clearConfirm`)}
        destructive
        pending={save.isPending}
        error={null}
        onConfirm={() => sendSave(() => setConfirmClear(false))}
      />
    </>
  );
}
