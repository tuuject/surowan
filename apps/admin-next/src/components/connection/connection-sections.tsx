import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Field } from '@tuuject/koi-react/field';
import { Input } from '@tuuject/koi-react/input';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingRow } from '@/components/business';
import { Panel } from '@/components/layout/panel';
import { SecretField } from '@/components/secret-input/secret-field.tsx';
import { TriggerKeywordsEditor } from '@/components/trigger-keywords';
import type { DiscordView } from '@/lib/api/discord.ts';
import type { TelegramView } from '@/lib/api/telegram.ts';
import {
  BUCKET_TIMING_MAX_SECONDS,
  type BucketTimingDraft,
  type BucketTimingKey,
  type ConnectionBaseline,
  type ConnectionDraft,
  type ConnectionParse,
} from '@/lib/connection-form.ts';
import type { ChatHost } from '@/lib/host.ts';
import { sameKeywordList } from '@/lib/trigger-keywords';

const BUCKET_FIELDS: readonly { readonly key: BucketTimingKey; readonly id: 'window' | 'max' | 'bump' }[] = [
  { key: 'bucket_window_seconds', id: 'window' },
  { key: 'bucket_max_seconds', id: 'max' },
  { key: 'bucket_bump_seconds', id: 'bump' },
];

export function ConnectionTokenSection({
  host,
  baseline,
  draft,
  errors,
  entries,
  savePending,
  refreshingEntries,
  onTokenChange,
  onTokenRemoveChange,
  onRefreshEntries,
}: {
  readonly host: ChatHost;
  readonly baseline: ConnectionBaseline;
  readonly draft: ConnectionDraft;
  readonly errors: ConnectionParse['errors']['token'];
  readonly entries: readonly string[];
  readonly savePending: boolean;
  readonly refreshingEntries: boolean;
  readonly onTokenChange: (token: ConnectionDraft['token']) => void;
  readonly onTokenRemoveChange: (remove: boolean) => void;
  readonly onRefreshEntries: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <div data-form-section="token">
      <Panel
        title={t(`pages.${host}.tokenTitle`)}
        description={baseline.tokenConfigured ? t(`pages.${host}.tokenConfigured`) : t(`pages.${host}.tokenMissing`)}
        action={
          baseline.tokenConfigured && !draft.tokenRemove ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              color="error"
              disabled={savePending}
              onClick={() => onTokenRemoveChange(true)}
            >
              {t(`pages.${host}.clear`)}
            </Button>
          ) : undefined
        }
        headingTabIndex={-1}
      >
        <div className={css({ display: 'flex', flexDirection: 'column', gap: '4', maxWidth: '480px' })}>
          {baseline.sectionPresent ? null : (
            <p className={css({ margin: '0', color: 'text-muted' })}>{t(`pages.${host}.sectionMissing`)}</p>
          )}
          {draft.tokenRemove ? (
            <Alert
              tone="warning"
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  color="secondary"
                  disabled={savePending}
                  onClick={() => onTokenRemoveChange(false)}
                >
                  {t('connection.token.undoRemove')}
                </Button>
              }
            >
              {t('connection.token.removePlanned')}
            </Alert>
          ) : (
            <>
              <SecretField
                label={t(`pages.${host}.tokenLabel`)}
                draft={draft.token}
                source={baseline.tokenSource}
                entries={entries}
                suggestedName={host}
                disabled={savePending}
                onChange={onTokenChange}
                idPrefix={`${host}-token`}
                valueError={errors === 'invalidToken' ? t('connection.token.invalid') : undefined}
                nameError={errors === 'nameReserved' ? t('connection.token.nameReserved') : undefined}
                entryError={errors === 'entryMissing' ? t('connection.token.entryMissing') : undefined}
              />
              {errors === 'entryMissing' ? (
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    color="secondary"
                    disabled={savePending || refreshingEntries}
                    onClick={onRefreshEntries}
                  >
                    {t('common.reload')}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </Panel>
    </div>
  );
}

export function ConnectionBucketTimingSection({
  view,
  draft,
  errors,
  savePending,
  onChange,
}: {
  readonly view: TelegramView | DiscordView;
  readonly draft: BucketTimingDraft;
  readonly errors: ConnectionParse['errors']['bucketTiming'];
  readonly savePending: boolean;
  readonly onChange: (key: BucketTimingKey, text: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const display = (key: BucketTimingKey, value: number | null): string =>
    value === null && key === 'bucket_max_seconds' ? t('pages.telegram.bucketMaxFollowsWindow') : String(value);
  return (
    <div data-form-section="bucketTiming">
      <Panel
        title={t('pages.telegram.bucketTitle')}
        description={t('pages.telegram.bucketDescription')}
        headingTabIndex={-1}
      >
        <div className={css({ display: 'flex', flexDirection: 'column', gap: '5' })}>
          {BUCKET_FIELDS.map(({ key, id }) => {
            const error = errors[key];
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
                    placeholder={key === 'bucket_max_seconds' ? t('pages.telegram.bucketMaxFollowsWindow') : undefined}
                    value={draft[key]}
                    onChange={(event) => onChange(key, event.target.value)}
                    disabled={savePending}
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
  );
}

export function ConnectionTriggerKeywordsSection({
  host,
  view,
  draft,
  savePending,
  onKeywordsChange,
  onKeywordInputChange,
}: {
  readonly host: ChatHost;
  readonly view: TelegramView | DiscordView;
  readonly draft: ConnectionDraft;
  readonly savePending: boolean;
  readonly onKeywordsChange: (keywords: readonly string[]) => void;
  readonly onKeywordInputChange: (input: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const description =
    host === 'discord'
      ? t('pages.telegram.triggerKeywordsDescriptionDiscord')
      : t('pages.telegram.triggerKeywordsDescription');
  const activeText =
    view.trigger_keywords.active.length === 0
      ? t('pages.telegram.triggerKeywordsNone')
      : view.trigger_keywords.active.join(t('common.separator') || ', ');
  return (
    <div data-form-section="triggerKeywords">
      <Panel title={t('pages.telegram.triggerKeywordsTitle')} description={description} headingTabIndex={-1}>
        <div className={css({ display: 'flex', flexDirection: 'column', gap: '5', minWidth: '0' })}>
          <TriggerKeywordsEditor
            label={t('pages.telegram.triggerKeywordsLabel')}
            help={t('pages.telegram.triggerKeywordsHelp')}
            keywords={draft.triggerKeywords}
            draft={draft.keywordInput}
            placeholder={t('pages.telegram.triggerKeywordsPlaceholder')}
            addLabel={t('pages.telegram.triggerKeywordsAdd')}
            emptyText={t('pages.telegram.triggerKeywordsEmpty')}
            disabled={savePending}
            onDraftChange={onKeywordInputChange}
            onChange={onKeywordsChange}
          />
          {sameKeywordList(view.trigger_keywords.saved, view.trigger_keywords.active) ? null : (
            <p role="status" className={css({ margin: '0', textStyle: 'small', color: 'warning-text' })}>
              {t('pages.telegram.bucketRunning', { value: activeText })}
            </p>
          )}
        </div>
      </Panel>
    </div>
  );
}

export function ConnectionBotMessagesSection({
  host,
  view,
  draft,
  savePending,
  onChange,
}: {
  readonly host: ChatHost;
  readonly view: TelegramView | DiscordView;
  readonly draft: ConnectionDraft;
  readonly savePending: boolean;
  readonly onChange: (enabled: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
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
                onCheckedChange={onChange}
                disabled={savePending}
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
  );
}
