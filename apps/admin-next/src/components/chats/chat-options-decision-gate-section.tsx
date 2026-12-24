import { Checkbox } from '@tuuject/koi-react/checkbox';
import { Input } from '@tuuject/koi-react/input';
import { Select } from '@tuuject/koi-react/select';
import { css } from '@tuuject/koi-react/styled-system/css';
import { Switch } from '@tuuject/koi-react/switch';
import { Textarea } from '@tuuject/koi-react/textarea';
import { type ReactElement, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { fieldSpec } from '@/components/decision-gate/fields.ts';
import { PageSection } from '@/components/sectioned-page';
import type { DecisionGateValues } from '@/lib/api/decision-gate.ts';
import { errorMessage } from '@/lib/errors';
import type { DecisionGateDraft } from './chat-options-draft.ts';

export function DecisionGateSection({
  draft,
  global,
  loading,
  globalError,
  error,
  disabled,
  onChange,
}: {
  readonly draft: DecisionGateDraft | null;
  readonly global: DecisionGateValues | undefined;
  readonly loading: boolean;
  readonly globalError: unknown;
  readonly error: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (draft: DecisionGateDraft) => void;
}): ReactElement {
  const { t } = useTranslation();
  const shown = (key: string): string | boolean => {
    if (draft === null) {
      return '';
    }
    if (draft.overridden[key] === true) {
      return draft.values[key] ?? '';
    }
    const value = global?.[key as keyof DecisionGateValues];
    return typeof value === 'boolean' ? value : String(value ?? '');
  };
  const toggle = (key: string, checked: boolean): void => {
    if (draft !== null) {
      onChange({ ...draft, overridden: { ...draft.overridden, [key]: checked } });
    }
  };
  const setValue = (key: string, value: string | boolean): void => {
    if (draft !== null) {
      onChange({ ...draft, values: { ...draft.values, [key]: value } });
    }
  };
  return (
    <PageSection id="decisionGate" title={t('pages.chats.decisionGateTitle')}>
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
        {loading ? (
          <p className={css({ margin: '0', color: 'text-muted' })}>{t('common.loading')}</p>
        ) : global === undefined || draft === null ? (
          <p role="alert" className={css({ margin: '0', color: 'error-text', overflowWrap: 'anywhere' })}>
            {t('pages.chats.decisionGateInheritedUnavailable')}: {errorMessage(globalError)}
          </p>
        ) : (
          <>
            <OverrideRow
              label={t('decisionGate.enabled')}
              overridden={draft.overridden.enabled === true}
              onOverrideChange={(checked) => toggle('enabled', checked)}
            >
              {({ id, ariaLabel }) => (
                <Switch
                  id={id}
                  aria-label={ariaLabel}
                  checked={shown('enabled') === true}
                  disabled={draft.overridden.enabled !== true}
                  onCheckedChange={(checked) => setValue('enabled', checked)}
                />
              )}
            </OverrideRow>
            <OverrideRow
              label={t('decisionGate.mode')}
              overridden={draft.overridden.mode === true}
              onOverrideChange={(checked) => toggle('mode', checked)}
            >
              {({ id, ariaLabel }) => (
                <Select
                  id={id}
                  aria-label={ariaLabel}
                  value={String(shown('mode') ?? 'shadow')}
                  disabled={draft.overridden.mode !== true}
                  onChange={(event) => setValue('mode', event.target.value)}
                >
                  <option value="shadow">{t('decisionGate.modeShadow')}</option>
                  <option value="enforce">{t('decisionGate.modeEnforce')}</option>
                </Select>
              )}
            </OverrideRow>
            {(['threshold', 'history_messages', 'pending_messages'] as const).map((key) => {
              const spec = fieldSpec(key);
              const label =
                key === 'threshold'
                  ? t('decisionGate.threshold')
                  : key === 'history_messages'
                    ? t('decisionGate.historyMessages')
                    : t('decisionGate.pendingMessages');
              return (
                <OverrideRow
                  key={key}
                  label={label}
                  overridden={draft.overridden[key] === true}
                  onOverrideChange={(checked) => toggle(key, checked)}
                >
                  {({ id, ariaLabel }) => (
                    <Input
                      id={id}
                      aria-label={ariaLabel}
                      type="number"
                      inputMode={spec.kind === 'number' ? 'decimal' : 'numeric'}
                      min={spec.min}
                      max={spec.max}
                      step={spec.kind === 'number' ? '0.01' : 1}
                      value={String(shown(key))}
                      disabled={draft.overridden[key] !== true}
                      onChange={(event) => setValue(key, event.target.value)}
                      dir="ltr"
                    />
                  )}
                </OverrideRow>
              );
            })}
            <OverrideRow
              label={t('decisionGate.instructions')}
              overridden={draft.overridden.instructions === true}
              onOverrideChange={(checked) => toggle('instructions', checked)}
            >
              {({ id, ariaLabel }) => (
                <Textarea
                  id={id}
                  aria-label={ariaLabel}
                  rows={4}
                  value={String(shown('instructions'))}
                  disabled={draft.overridden.instructions !== true}
                  onChange={(event) => setValue('instructions', event.target.value)}
                  dir="auto"
                />
              )}
            </OverrideRow>
          </>
        )}
      </fieldset>
      {error === undefined ? null : (
        <p role="alert" className={css({ textStyle: 'body', color: 'error-text' })}>
          {error}
        </p>
      )}
    </PageSection>
  );
}

function OverrideRow({
  label,
  overridden,
  onOverrideChange,
  children,
}: {
  readonly label: string;
  readonly overridden: boolean;
  readonly onOverrideChange: (checked: boolean) => void;
  readonly children: (props: { readonly id: string; readonly ariaLabel: string }) => ReactElement;
}): ReactElement {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className={css({ display: 'flex', flexDirection: 'column', gap: '2' })}>
      <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '3' })}>
        <span className={css({ textStyle: 'label', color: 'text' })}>{label}</span>
        <Checkbox
          label={t('pages.chats.decisionGateOverrideField', { field: label })}
          checked={overridden}
          onCheckedChange={onOverrideChange}
        />
      </div>
      {children({ id, ariaLabel: label })}
    </div>
  );
}
