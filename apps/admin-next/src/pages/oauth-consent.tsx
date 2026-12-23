import { useMutation, useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { Alert } from '@tuuject/koi-react/alert';
import { Button } from '@tuuject/koi-react/button';
import { Field } from '@tuuject/koi-react/field';
import { RadioGroup } from '@tuuject/koi-react/radio-group';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type FormEvent, type ReactElement, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthLayout } from '@/components/app-shell/AuthLayout';
import type { ApiKeyMode } from '@/lib/api/admin.ts';
import { getOauthPending, submitOauthConsent } from '@/lib/api/admin.ts';
import { errorMessage } from '@/lib/errors';
import { MODES } from './api-keys-dialogs.tsx';

const formClass = css({ display: 'flex', flexDirection: 'column', gap: '4' });
const redirectClass = css({ display: 'flex', flexDirection: 'column', gap: '1' });
const actionsClass = css({ display: 'flex', flexDirection: 'column', gap: '3' });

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
  const onAllow = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    decideOnce(true);
  };

  const title = t('pages.oauthConsent.title');
  if (pending.isError) {
    return (
      <AuthLayout title={title}>
        <Alert tone="error">{t('pages.oauthConsent.invalidRequest')}</Alert>
      </AuthLayout>
    );
  }
  if (pending.data === undefined) {
    return (
      <AuthLayout title={title}>
        <Spinner label={t('common.loading')} />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title={title} description={t('pages.oauthConsent.description', { name: pending.data.client_name })}>
      <form className={formClass} onSubmit={onAllow}>
        <div className={redirectClass}>
          <span className={css({ textStyle: 'small', color: 'text-muted' })}>{t('pages.oauthConsent.redirect')}</span>
          <RedirectUri value={pending.data.redirect_uri} />
        </div>
        <Field label={t('pages.oauthConsent.mode')} help={t(`pages.apiKeys.modeHints.${mode}`)}>
          <RadioGroup
            name="mode"
            value={mode}
            disabled={decide.isPending}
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
        {decide.isError ? <Alert tone="error">{errorMessage(decide.error)}</Alert> : null}
        <div className={actionsClass}>
          <Button
            type="button"
            variant="outline"
            color="secondary"
            size="lg"
            fullWidth
            disabled={decide.isPending}
            onClick={() => {
              decideOnce(false);
            }}
          >
            {t('pages.oauthConsent.deny')}
          </Button>
          <Button type="submit" size="lg" fullWidth loading={decide.isPending} disabled={decide.isPending}>
            {t('pages.oauthConsent.allow')}
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}
