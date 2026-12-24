import { IconButton } from '@tuuject/koi-react/button';
import { Field } from '@tuuject/koi-react/field';
import { InfoIcon } from '@tuuject/koi-react/icons';
import { Input } from '@tuuject/koi-react/input';
import { RadioGroup } from '@tuuject/koi-react/radio-group';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import { Tooltip } from '@tuuject/koi-react/tooltip';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingRow } from '@/components/business';
import { PageSection } from '@/components/sectioned-page';
import type { GroupMemoryDraft } from './chat-options-draft.ts';

export function GroupMemorySection({
  draft,
  error,
  disabled,
  onChange,
}: {
  readonly draft: GroupMemoryDraft;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<GroupMemoryDraft>) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <PageSection id="groupMemory" title={t('pages.chats.groupMemoryTitle')}>
      <fieldset
        disabled={disabled}
        className={css({
          minInlineSize: '0',
          margin: '0',
          padding: '0',
          border: '0',
          '& > :not(:last-child)': { marginBlockEnd: '4' },
        })}
      >
        <SettingRow label={t('pages.chats.groupMemoryEnable')} description={t('pages.chats.groupMemoryEnableHint')}>
          {({ id, describedBy }) => (
            <Switch
              id={id}
              aria-describedby={describedBy}
              checked={draft.enabled}
              onCheckedChange={(enabled) => onChange({ enabled })}
            />
          )}
        </SettingRow>
        <Field
          label={t('pages.chats.groupMemoryIdle')}
          help={
            <>
              <span className={css({ display: 'block' })}>{t('pages.chats.groupMemoryIdleHint')}</span>
              <span className={css({ display: 'block' })}>{t('pages.chats.groupMemoryCutover')}</span>
            </>
          }
        >
          <Input
            type="number"
            min={1}
            max={1_440}
            step={1}
            disabled={!draft.enabled}
            value={draft.idleMinutes}
            onChange={(event) => onChange({ idleMinutes: event.target.value })}
            dir="ltr"
          />
        </Field>
        <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
          <div className={css({ display: 'flex', alignItems: 'center', gap: '1' })}>
            <span className={css({ textStyle: 'label', color: 'text' })}>{t('pages.chats.groupMemoryThirtyHour')}</span>
            <Tooltip content={t('pages.chats.groupMemoryThirtyHourTooltip')}>
              <IconButton size="sm" label={t('pages.chats.groupMemoryThirtyHourAbout')} icon={<InfoIcon />} />
            </Tooltip>
          </div>
          <RadioGroup
            label={t('pages.chats.groupMemoryThirtyHour')}
            value={draft.thirtyHourClock}
            disabled={!draft.enabled}
            onChange={(value) => {
              if (value === 'off' || value === 'non_overlapping' || value === 'overlapping') {
                onChange({ thirtyHourClock: value });
              }
            }}
            options={[
              {
                value: 'off',
                label: t('pages.chats.groupMemoryThirtyHourOff'),
                description: t('pages.chats.groupMemoryThirtyHourOffHint'),
              },
              {
                value: 'non_overlapping',
                label: t('pages.chats.groupMemoryThirtyHourExclusive'),
                description: t('pages.chats.groupMemoryThirtyHourExclusiveHint'),
              },
              {
                value: 'overlapping',
                label: t('pages.chats.groupMemoryThirtyHourOverlap'),
                description: t('pages.chats.groupMemoryThirtyHourOverlapHint'),
              },
            ]}
          />
        </div>
      </fieldset>
      {error === undefined ? null : (
        <p role="alert" className={css({ textStyle: 'body', color: 'error-text' })}>
          {error}
        </p>
      )}
    </PageSection>
  );
}
