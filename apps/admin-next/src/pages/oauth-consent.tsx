import { useMutation, useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { Alert } from '@tuuject/koi-react/alert';
import { Avatar } from '@tuuject/koi-react/avatar';
import { Badge } from '@tuuject/koi-react/badge';
import { Button } from '@tuuject/koi-react/button';
import { Card } from '@tuuject/koi-react/card';
import { Checkbox } from '@tuuject/koi-react/checkbox';
import { Divider } from '@tuuject/koi-react/divider';
import { ErrorIcon, WarningIcon } from '@tuuject/koi-react/icons';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type FormEvent, type ReactElement, type ReactNode, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { AuthFrame } from '@/components/app-shell/AuthLayout';
import { TechText } from '@/components/business/bidi-text';
import { ScopeRow } from '@/components/status/ScopeRow';
import { getOauthPending, submitOauthConsent } from '@/lib/api/admin.ts';
import { ApiError } from '@/lib/api/core.ts';
import { errorMessage } from '@/lib/errors';
import { consentMode } from '@/lib/oauth-consent.ts';

const cardClass = css({ width: 'min(460px, 100%)', boxSizing: 'border-box' });
const formClass = css({ display: 'flex', flexDirection: 'column', gap: '6' });
const headerClass = css({ display: 'flex', alignItems: 'center', gap: '3' });
const headerTextClass = css({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '1',
  minWidth: '0',
});
const appNameClass = css({
  textStyle: 'heading-3',
  fontWeight: 'bold',
  color: 'text',
  overflowWrap: 'anywhere',
});
const requestClass = css({ display: 'flex', flexDirection: 'column', gap: '3' });
const requestTitleClass = css({ margin: '0', textStyle: 'heading-2', color: 'text', overflowWrap: 'anywhere' });
const requestBodyClass = css({ margin: '0', textStyle: 'body', color: 'text-muted' });
const detailGridClass = css({
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr)',
  rowGap: '2',
  columnGap: '4',
  alignItems: 'baseline',
});
const detailTermClass = css({ textStyle: 'small', color: 'text-muted' });
const detailValueClass = css({ textStyle: 'body', color: 'text' });
/** An address the administrator has to recognize, breaking only after its separators. */
const addressClass = css({ fontFamily: 'mono', overflowWrap: 'anywhere' });
const sectionClass = css({ display: 'flex', flexDirection: 'column', gap: '4' });
const sectionTitleClass = css({ margin: '0', textStyle: 'heading-3', color: 'text' });
const sectionBodyClass = css({ display: 'flex', flexDirection: 'column', gap: '4' });
const actionsClass = css({ display: 'flex', flexDirection: 'column', gap: '3' });
const statusClass = css({
  minHeight: '60vh',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  textAlign: 'center',
  gap: '6',
});
const statusErrorIconClass = css({ flex: 'none', color: 'error-text' });
const statusWarningIconClass = css({ flex: 'none', color: 'warning-text' });
const statusTextClass = css({ display: 'flex', flexDirection: 'column', gap: '2' });
const statusTitleClass = css({ margin: '0', textStyle: 'heading-1', fontWeight: 'bold', color: 'text' });
const statusMessageClass = css({ margin: '0', textStyle: 'body', color: 'text-muted' });

/**
 * An address the administrator has to recognize: mono, isolated left to right
 * and broken only after its separators, so a long redirect stays copyable.
 */
function AddressValue({ value }: { readonly value: string }): ReactElement {
  const chunks = value.split(/(?<=[/_.?:&=-])/);
  return (
    <TechText className={addressClass}>
      {chunks.map((chunk, index) => (
        <span key={`${String(index)}:${chunk}`}>
          {chunk}
          {index < chunks.length - 1 ? <wbr /> : null}
        </span>
      ))}
    </TechText>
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

/** A "one state" page: the icon is the hero mark, then the title and message as one group, then the action. */
function ConsentStatus({
  icon,
  title,
  message,
  children,
}: {
  readonly icon: ReactElement;
  readonly title: string;
  readonly message: string;
  readonly children?: ReactNode;
}): ReactElement {
  return (
    <div className={statusClass}>
      {icon}
      <div className={statusTextClass}>
        <h1 className={statusTitleClass}>{title}</h1>
        <p role="alert" className={statusMessageClass}>
          {message}
        </p>
      </div>
      {children}
    </div>
  );
}

/**
 * The consent screen a third-party app shows before it can reach the panel:
 * the requesting app, the read scope it always gets, and the write and paid
 * extras the administrator may add. Both extras start ticked; approving folds
 * them into the four-mode value the server takes and redirects to the app.
 */
export default function OauthConsentPage(): ReactElement {
  const { t } = useTranslation();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const pending = useQuery({
    queryKey: ['oauth-pending', search],
    queryFn: () => getOauthPending(searchString(search)),
    retry: false,
  });
  const [write, setWrite] = useState(true);
  const [paid, setPaid] = useState(true);
  const deciding = useRef(false);
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      submitOauthConsent({
        ...Object.fromEntries(
          Object.entries(search).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
        ),
        approve,
        mode: consentMode(write, paid),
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

  let content: ReactNode;
  if (pending.isError) {
    // Only a 400 means the request itself is wrong; anything else may work on another try.
    const invalid = pending.error instanceof ApiError && pending.error.status === 400;
    content = invalid ? (
      <ConsentStatus
        icon={<ErrorIcon size={64} className={statusErrorIconClass} />}
        title={t('pages.oauthConsent.invalidTitle')}
        message={t('pages.oauthConsent.invalidMessage')}
      />
    ) : (
      <ConsentStatus
        icon={<WarningIcon size={64} className={statusWarningIconClass} />}
        title={t('common.requestFailed')}
        message={errorMessage(pending.error)}
      >
        <Button onClick={() => void pending.refetch()}>{t('common.retry')}</Button>
      </ConsentStatus>
    );
  } else if (pending.data === undefined) {
    content = <Spinner label={t('common.loading')} />;
  } else {
    const domain = appDomain(pending.data.client_id);
    content = (
      <Card className={cardClass}>
        <form className={formClass} onSubmit={onAllow}>
          <div className={headerClass}>
            <Avatar name={pending.data.client_name} size="lg" shape="square" />
            <div className={headerTextClass}>
              {/* The app's own name: whatever script it was registered in, never translated. */}
              <span dir="auto" className={appNameClass}>
                {pending.data.client_name}
              </span>
              <Badge tone="primary">{t('pages.oauthConsent.thirdParty')}</Badge>
            </div>
          </div>

          <div className={css({ display: 'flex', flexDirection: 'column' })}>
            <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
              <div className={requestClass}>
                <h1 className={requestTitleClass}>
                  {/* The name is untrusted: it is a React child, never parsed as markup by Trans. */}
                  <Trans
                    i18nKey="pages.oauthConsent.request"
                    components={{ app: <bdi dir="auto">{pending.data.client_name}</bdi> }}
                  />
                </h1>
                <p className={requestBodyClass}>{t('pages.oauthConsent.requestBody')}</p>
              </div>

              {domain === null ? <Alert tone="warning">{t('pages.oauthConsent.unverified')}</Alert> : null}

              <dl className={detailGridClass}>
                {domain === null ? null : (
                  <>
                    <dt className={detailTermClass}>{t('pages.oauthConsent.domain')}</dt>
                    <dd className={detailValueClass}>
                      <TechText className={addressClass}>{domain}</TechText>
                    </dd>
                  </>
                )}
                <dt className={detailTermClass}>{t('pages.oauthConsent.redirect')}</dt>
                <dd className={detailValueClass}>
                  <AddressValue value={pending.data.redirect_uri} />
                </dd>
              </dl>
            </div>

            <Divider />

            <div className={sectionClass}>
              <h2 className={sectionTitleClass}>{t('pages.oauthConsent.basicTitle')}</h2>
              <div className={sectionBodyClass}>
                <ScopeRow
                  label={t('pages.oauthConsent.scopes.read.label')}
                  description={t('pages.oauthConsent.scopes.read.description')}
                />
              </div>
            </div>

            <Divider />

            <div className={sectionClass}>
              <h2 className={sectionTitleClass}>{t('pages.oauthConsent.extraTitle')}</h2>
              <div className={sectionBodyClass}>
                <Checkbox
                  label={t('pages.oauthConsent.scopes.write.label')}
                  description={t('pages.oauthConsent.scopes.write.description')}
                  checked={write}
                  disabled={decide.isPending}
                  onCheckedChange={(checked) => {
                    setWrite(checked);
                  }}
                />
                <Checkbox
                  label={t('pages.oauthConsent.scopes.paid.label')}
                  description={t('pages.oauthConsent.scopes.paid.description')}
                  checked={paid}
                  disabled={decide.isPending}
                  onCheckedChange={(checked) => {
                    setPaid(checked);
                  }}
                />
              </div>
            </div>
          </div>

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
      </Card>
    );
  }

  return <AuthFrame toggles="flow">{content}</AuthFrame>;
}
