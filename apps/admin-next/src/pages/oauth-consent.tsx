import { useMutation, useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Field } from '@tuuject/koi-react/field';
import { RadioGroup } from '@tuuject/koi-react/radio-group';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ReactElement, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KvList } from '@/components/business';
import { Panel } from '@/components/layout/panel';
import type { ApiKeyMode } from '@/lib/api/admin.ts';
import { getOauthPending, submitOauthConsent } from '@/lib/api/admin.ts';
import { errorMessage } from '@/lib/errors';
import { MODES } from './api-keys-dialogs.tsx';

function RedirectUri({ value }: { readonly value: string }): ReactElement {
  const chunks = value.split(/(?<=[/_.?:&=-])/);
  return (
    <span className={css({ fontFamily: 'mono', overflowWrap: 'anywhere' })}>
      {chunks.map((chunk, index) => (
        <span key={`${String(index)}:${chunk}`}>
          {chunk}
          {index < chunks.length - 1 ? <wbr /> : null}
        </span>
      ))}
    </span>
  );
}

function searchString(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === 'string' && value.length > 0) {
      params.set(key, value);
    }
  }
  const encoded = params.toString();
  return encoded.length === 0 ? '' : `?${encoded}`;
}

export default function OauthConsentPage(): ReactElement {
  const { t } = useTranslation();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const pending = useQuery({
    queryKey: ['oauth-pending', search],
    queryFn: () => getOauthPending(searchString(search)),
    retry: false,
  });
  const [mode, setMode] = useState<ApiKeyMode>('read');
  const deciding = useRef(false);
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      submitOauthConsent({
        ...Object.fromEntries(
          Object.entries(search).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
        ),
        approve,
        mode,
      }),
    onSuccess: (result) => {
      window.location.assign(result.redirect);
    },
    onError: () => {
      deciding.current = false;
    },
  });
  const decideOnce = (approve: boolean) => {
    if (deciding.current || decide.isPending) {
      return;
    }
    deciding.current = true;
    decide.mutate(approve);
  };

  return (
    <div className={css({ width: 'min(32rem, 100%)', marginInline: 'auto' })}>
      {pending.isError ? <Alert tone="error">{t('pages.oauthConsent.invalidRequest')}</Alert> : null}
      {pending.data === undefined ? null : (
        <Panel title={t('pages.oauthConsent.title')}>
          <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
            <KvList
              columns={1}
              items={[
                { label: t('pages.apiKeys.oauthClient'), value: pending.data.client_name },
                {
                  label: t('pages.oauthConsent.redirect'),
                  value: <RedirectUri value={pending.data.redirect_uri} />,
                },
              ]}
            />
            <Field label={t('pages.oauthConsent.mode')}>
              <RadioGroup
                value={mode}
                onChange={(value) => {
                  const selected = MODES.find((candidate) => candidate === value);
                  if (selected !== undefined) {
                    setMode(selected);
                  }
                }}
                options={MODES.map((candidate) => ({
                  value: candidate,
                  label: t(`pages.apiKeys.modes.${candidate}`),
                }))}
              />
            </Field>
            <p className={css({ textStyle: 'small', color: 'text-muted' })}>{t(`pages.apiKeys.modeHints.${mode}`)}</p>
            {decide.isError ? <Alert tone="error">{errorMessage(decide.error)}</Alert> : null}
            <div className={css({ display: 'flex', gap: '3', justifyContent: 'flex-end' })}>
              <Button
                variant="outline"
                disabled={decide.isPending}
                onClick={() => {
                  decideOnce(false);
                }}
              >
                {t('pages.oauthConsent.deny')}
              </Button>
              <Button
                disabled={decide.isPending}
                loading={decide.isPending}
                onClick={() => {
                  decideOnce(true);
                }}
              >
                {t('pages.oauthConsent.allow')}
              </Button>
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
}
