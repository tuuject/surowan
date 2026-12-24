import { Button, IconButton } from '@tuuject/koi-react/button';
import { Card } from '@tuuject/koi-react/card';
import { PlusIcon, TrashIcon } from '@tuuject/koi-react/icons';
import { Input } from '@tuuject/koi-react/input';
import { RadioGroup } from '@tuuject/koi-react/radio-group';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { WeekWindowsChart } from '@/components/chats/week-windows-chart';
import { PageSection } from '@/components/sectioned-page';
import { TriggerKeywordsEditor, TriggerKeywordTags } from '@/components/trigger-keywords';
import type { ChatEntry, ChatsView, ParticipationWindow } from '@/lib/api/chats.ts';
import type { ChatHost } from '@/lib/host.ts';
import { unrestrictedHintKind } from './active-hours.ts';
import { summarizeWindows } from '@/lib/participation';
import {
  draftsFromWindows,
  nextWindowKey,
  type ParticipationDraft,
  type WindowDraft,
  windowFromDraft,
} from './chat-options-draft.ts';

export function ParticipationSection({
  host,
  view,
  chat,
  draft,
  error,
  disabled,
  onChange,
}: {
  readonly host: ChatHost;
  readonly view: ChatsView;
  readonly chat: ChatEntry;
  readonly draft: ParticipationDraft;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<ParticipationDraft>) => void;
}): ReactElement {
  const { t } = useTranslation();
  const saved = chat.saved ?? chat.active;
  const participation = saved?.participation ?? null;
  const timezone = saved?.timezone ?? view.timezone;
  const dayLabels = t('pages.chats.weekdaysShort').split(',');
  const dailyLabel = t('pages.chats.daily');
  const summarize = (windows: readonly ParticipationWindow[]): string =>
    summarizeWindows(windows, { dayLabels, dailyLabel, separator: t('common.separator') });
  const globalWindows = view.global_participation?.active_windows ?? [];
  const globalKeywords = view.global_participation?.trigger_keywords ?? [];
  const attention = participation?.attention_window_seconds;
  const previewWindows =
    draft.mode === 'custom'
      ? (draft.drafts.map(windowFromDraft).filter((window) => window !== undefined) as ParticipationWindow[])
      : [];
  const setDraft = (key: string, patch: (item: WindowDraft) => WindowDraft): void => {
    onChange({ drafts: draft.drafts.map((item) => (item.key === key ? patch(item) : item)) });
  };
  const unrestrictedHint = unrestrictedHintKind(view.global_participation);
  return (
    <PageSection id="participation" title={t('pages.chats.options.participationTitle')}>
      <fieldset
        disabled={disabled}
        className={css({
          minInlineSize: '0',
          margin: '0',
          padding: '0',
          border: '0',
          '& > :not(:last-child)': { marginBlockEnd: '5' },
        })}
      >
        <RadioGroup
          label={t('pages.chats.colActiveHours')}
          value={draft.mode}
          onChange={(value) => {
            if (value !== 'unrestricted' && value !== 'none' && value !== 'custom' && value !== 'ask') {
              return;
            }
            // Choosing custom periods starts from the inherited global schedule so an
            // admin cannot silently drop it by saving an empty editor.
            const drafts =
              value === 'custom' && draft.drafts.length === 0 && globalWindows.length > 0
                ? draftsFromWindows(globalWindows)
                : draft.drafts;
            onChange({ mode: value, drafts });
          }}
          options={[
            {
              value: 'unrestricted',
              label: t('pages.chats.modeUnrestricted'),
              description:
                unrestrictedHint === 'globalWindows'
                  ? t('pages.chats.modeUnrestrictedHintGlobal', { windows: summarize(globalWindows) })
                  : unrestrictedHint === 'globalGate'
                    ? t('pages.chats.modeUnrestrictedHintGlobalGate')
                    : t('pages.chats.modeUnrestrictedHint'),
            },
            host === 'discord'
              ? { value: 'ask', label: t('pages.chats.modeAtOnly'), description: t('pages.chats.modeAtOnlyHint') }
              : { value: 'ask', label: t('pages.chats.modeAskOnly') },
            { value: 'none', label: t('pages.chats.modeNone'), description: t('pages.chats.modeNoneHint') },
            { value: 'custom', label: t('pages.chats.modeCustom'), description: t('pages.chats.modeCustomHint') },
          ]}
        />
        {draft.mode !== 'unrestricted' && draft.mode !== 'ask' ? (
          <WeekWindowsChart windows={previewWindows} timezone={timezone} />
        ) : null}
        {draft.mode === 'custom' ? (
          <div className={css({ display: 'flex', flexDirection: 'column', gap: '3' })}>
            <div className={css({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '3' })}>
              <h3 className={css({ margin: '0', textStyle: 'label' })}>{t('pages.chats.windowsLabel')}</h3>
              <Button
                type="button"
                data-testid="add-window"
                variant="outline"
                onClick={() =>
                  onChange({
                    drafts: [
                      ...draft.drafts,
                      {
                        key: nextWindowKey(),
                        start: '09:00',
                        end: '18:00',
                        endMidnight: false,
                        days: [true, true, true, true, true, true, true],
                      },
                    ],
                  })
                }
                iconStart={<PlusIcon />}
              >
                {t('pages.chats.addWindow')}
              </Button>
            </div>
            {draft.drafts.length === 0 ? (
              <p className={css({ textStyle: 'small', color: 'text-muted' })}>{t('pages.chats.windowsEmpty')}</p>
            ) : null}
            {draft.drafts.map((item, index) => (
              <Card key={item.key} variant="filled" className={css({ gap: '3' })}>
                <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
                  <Input
                    type="time"
                    value={item.start}
                    aria-label={`${t('pages.chats.startLabel')} ${index + 1}`}
                    onChange={(event) => setDraft(item.key, (current) => ({ ...current, start: event.target.value }))}
                    className={css({ width: '108px' })}
                    dir="ltr"
                  />
                  <span className={css({ color: 'text-muted' })} aria-hidden="true">
                    –
                  </span>
                  <Input
                    type="time"
                    value={item.end}
                    disabled={item.endMidnight}
                    aria-label={`${t('pages.chats.endLabel')} ${index + 1}`}
                    onChange={(event) => setDraft(item.key, (current) => ({ ...current, end: event.target.value }))}
                    className={css({ width: '108px' })}
                    dir="ltr"
                  />
                  <Button
                    type="button"
                    variant={item.endMidnight ? 'soft' : 'outline'}
                    color="secondary"
                    aria-pressed={item.endMidnight}
                    title={t('pages.chats.endMidnight')}
                    onClick={() => setDraft(item.key, (current) => ({ ...current, endMidnight: !current.endMidnight }))}
                  >
                    24:00
                  </Button>
                  <span className={css({ marginInlineStart: 'auto' })}>
                    <IconButton
                      variant="ghost"
                      color="error"
                      onClick={() => onChange({ drafts: draft.drafts.filter((entry) => entry.key !== item.key) })}
                      label={t('pages.chats.removeWindow')}
                      icon={<TrashIcon />}
                    />
                  </span>
                </div>
                <div className={css({ display: 'flex', flexWrap: 'wrap', gap: '2' })}>
                  {dayLabels.map((label, dayIndex) => {
                    const on = item.days[dayIndex] ?? false;
                    return (
                      <Button
                        key={label}
                        type="button"
                        size="sm"
                        shape="pill"
                        variant={on ? 'soft' : 'outline'}
                        color={on ? 'primary' : 'secondary'}
                        aria-pressed={on}
                        onClick={() =>
                          setDraft(item.key, (current) => ({
                            ...current,
                            days: current.days.map((value, position) => (position === dayIndex ? !value : value)),
                          }))
                        }
                      >
                        {label}
                      </Button>
                    );
                  })}
                </div>
              </Card>
            ))}
          </div>
        ) : null}
        {draft.mode === 'ask' ? (
          draft.keywords.length > 0 || globalKeywords.length > 0 ? (
            <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
              {t('pages.chats.keywordsInactive')}
            </p>
          ) : null
        ) : (
          <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
            <TriggerKeywordsEditor
              label={t('pages.chats.keywordsLabel')}
              help={t('pages.chats.keywordsHelp')}
              keywords={draft.keywords}
              draft={draft.keywordInput}
              placeholder={t('pages.chats.keywordsPlaceholder')}
              addLabel={t('pages.chats.keywordsAdd')}
              emptyText={t('pages.chats.keywordsEmpty')}
              disabled={disabled}
              onDraftChange={(keywordInput) => onChange({ keywordInput })}
              onChange={(keywords) => onChange({ keywords })}
            />
            <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
              <div>
                <h3 className={css({ margin: '0', textStyle: 'label' })}>{t('pages.chats.keywordsInherited')}</h3>
                <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
                  {t('pages.chats.keywordsInheritedHint', { host: host === 'discord' ? 'Discord' : 'Telegram' })}
                </p>
              </div>
              <TriggerKeywordTags keywords={globalKeywords} emptyText={t('pages.chats.keywordsInheritedEmpty')} />
            </div>
          </div>
        )}
        {attention !== undefined ? (
          <p className={css({ margin: '0', textStyle: 'small', color: 'text-muted' })}>
            {t('pages.chats.attentionPreserved', { seconds: attention })}
          </p>
        ) : null}
      </fieldset>
      {error === undefined ? null : (
        <p role="alert" className={css({ textStyle: 'body', color: 'error-text' })}>
          {error}
        </p>
      )}
    </PageSection>
  );
}
