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
import { ApiError } from '@/lib/api/core.ts';
import { errorMessage } from '@/lib/errors';
import { MODES } from './api-keys-dialogs.tsx';

const formClass = css({ display: 'flex', flexDirection: 'column', gap: '4' });
const detailClass = css({ display: 'flex', flexDirection: 'column', gap: '1' });
const actionsClass = css({ display: 'flex', flexDirection: 'column', gap: '3' });

/** An address the administrator has to recognize, breaking only after its separators. */
function AddressDetail({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
  const chunks = value.split(/(?<=[/_.?:&=-])/);
  return (
    <div className={detailClass}>
      <span className={css({ textStyle: 'small', color: 'text-muted' })}>{label}</span>
      <span className={css({ fontFamily: 'mono', overflowWrap: 'anywhere' })}>
        {chunks.map((chunk, index) => (
          <span key={`${String(index)}:${chunk}`}>
            {chunk}
            {index < chunks.length - 1 ? <wbr /> : null}
          </span>
        ))}
      </span>
    </div>
  );
}

/**
 * The host whose metadata document names the app. `null` for an app that
 * registered itself: its ID is not a URL, and nothing backs the name it gave.
 */
function appDomain(clientId: string): string | null {
  return URL.canParse(clientId) ? new URL(clientId).host : null;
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
    // Only a 400 means the request itself is wrong; anything else may work on another try.
    const invalid = pending.error instanceof ApiError && pending.error.status === 400;
    return (
      <AuthLayout title={title}>
        {invalid ? (
          <Alert tone="error">{t('pages.oauthConsent.invalidRequest')}</Alert>
        ) : (
          <Alert
            tone="error"
            action={
              <Button size="sm" variant="ghost" color="secondary" onClick={() => void pending.refetch()}>
                {t('common.retry')}
              </Button>
            }
          >
            {errorMessage(pending.error)}
          </Alert>
        )}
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

  const domain = appDomain(pending.data.client_id);
  return (
    <AuthLayout title={title} description={t('pages.oauthConsent.description', { name: pending.data.client_name })}>
      <form className={formClass} onSubmit={onAllow}>
        {domain === null ? (
          <Alert tone="warning">{t('pages.oauthConsent.unverified')}</Alert>
        ) : (
          <AddressDetail label={t('pages.oauthConsent.domain')} value={domain} />
        )}
        <AddressDetail label={t('pages.oauthConsent.redirect')} value={pending.data.redirect_uri} />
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
