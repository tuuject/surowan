import { Field } from '@tuuject/koi-react/field';
import { Input } from '@tuuject/koi-react/input';
import { RadioGroup } from '@tuuject/koi-react/radio-group';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageSection } from '@/components/sectioned-page';
import type { ChatsView } from '@/lib/api/chats.ts';
import type { ProactiveDraft } from './chat-options-draft.ts';

export function ProactiveSection({
  view,
  draft,
  error,
  disabled,
  onChange,
}: {
  readonly view: ChatsView;
  readonly draft: ProactiveDraft;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<ProactiveDraft>) => void;
}): ReactElement {
  const { t } = useTranslation();
  const globalSettings = view.effective_global_proactive_reply ?? {
    enabled: false,
    base_probability: 0,
    increment: 0,
    hard_pity: 1,
  };
  const globalSummary = t('pages.chats.proactiveGlobalSummary', {
    base: String(Number((globalSettings.base_probability * 100).toFixed(2))),
    increment: String(Number((globalSettings.increment * 100).toFixed(2))),
    pity: globalSettings.hard_pity,
  });
  return (
    <PageSection id="proactive" title={t('pages.chats.proactiveTitle')}>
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
          label={t('pages.chats.colProactive')}
          value={draft.mode}
          onChange={(next) => {
            if (next === 'inherit' || next === 'off' || next === 'custom') {
              onChange({ mode: next });
            }
          }}
          options={[
            {
              value: 'inherit',
              label: t('pages.chats.proactiveInherit'),
              description: globalSettings.enabled
                ? t('pages.chats.proactiveInheritHint', { summary: globalSummary })
                : t('pages.chats.proactiveInheritOffHint'),
            },
            { value: 'off', label: t('pages.chats.proactiveOff'), description: t('pages.chats.proactiveOffHint') },
            {
              value: 'custom',
              label: t('pages.chats.proactiveCustom'),
              description: t('pages.chats.proactiveCustomHint'),
            },
          ]}
        />
        {draft.mode === 'custom' ? (
          <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
            <Field label={t('pages.chats.proactiveBase')}>
              <Input
                type="number"
                min={0}
                max={100}
                step={1}
                value={draft.base}
                onChange={(event) => onChange({ base: event.target.value })}
                dir="ltr"
              />
            </Field>
            <Field label={t('pages.chats.proactiveIncrement')}>
              <Input
                type="number"
                min={0}
                max={100}
                step={1}
                value={draft.increment}
                onChange={(event) => onChange({ increment: event.target.value })}
                dir="ltr"
              />
            </Field>
            <Field label={t('pages.chats.proactivePity')}>
              <Input
                type="number"
                min={1}
                step={1}
                value={draft.pity}
                onChange={(event) => onChange({ pity: event.target.value })}
                dir="ltr"
              />
            </Field>
          </div>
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
