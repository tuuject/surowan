import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  type ErrorComponentProps,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { Button } from '@tuuject/koi-react/button';
import { Spinner } from '@tuuject/koi-react/spinner';
import { css } from '@tuuject/koi-react/styled-system/css';
import { type ComponentType, lazy, type ReactElement, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { AppShell } from '@/components/app-shell/AppShell';
import { NotFound } from '@/components/status/NotFound';
import { logout } from '@/lib/api/auth.ts';
import type { SessionState } from '@/lib/api/core.ts';
import { ApiError } from '@/lib/api/core.ts';
import { sessionQuery } from '@/lib/queries';
import { LoginForm } from '@/pages/auth';
import OauthConsentPage from '@/pages/oauth-consent';

const UNAUTHENTICATED_SESSION: SessionState = {
  authenticated: false,
  username: null,
  expires_at: null,
  passkeys_enabled: false,
  mcp_oauth_enabled: false,
  has_password: null,
  official_docker_image: false,
  agentation: false,
};

/**
 * The annotation toolbar, fetched only once the session says the developer
 * switch is on. A chunk that fails to load (a redeploy under an open tab)
 * leaves the shell running without the toolbar instead of failing the page.
 */
const AgentationToolbar = lazy<ComponentType>(() =>
  import('@/components/agentation-toolbar').catch((error: unknown) => {
    console.warn('The Agentation toolbar failed to load', error);
    return { default: () => null };
  }),
);

interface RouterContext {
  readonly queryClient: QueryClient;
}

function Centered({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className={css({ display: 'flex', minHeight: '100%', alignItems: 'center', justifyContent: 'center' })}>
      {children}
    </div>
  );
}

function AuthGate(): React.ReactNode {
  const { data, isPending, error } = useQuery(sessionQuery);
  const { t } = useTranslation();
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  if (isPending) {
    return (
      <Centered>
        <Spinner label={t('common.loading')} />
      </Centered>
    );
  }

  if (error) {
    const message = error instanceof ApiError ? `${error.code}: ${error.message}` : t('common.requestFailed');
    return (
      <Centered>
        <div className={css({ textAlign: 'center' })}>
          <p className={css({ color: 'error-text', fontWeight: 'bold' })}>{t('common.requestFailed')}</p>
          <p className={css({ textStyle: 'small', color: 'text-muted', marginTop: '2' })}>{message}</p>
        </div>
      </Centered>
    );
  }

  if (data === undefined) {
    return (
      <Centered>
        <Spinner label={t('common.loading')} />
      </Centered>
    );
  }

  if (!data.authenticated) {
    // The session is the single source for whether passkeys are configured:
    // a server built without `admin.public_url` never shows the passkey entry.
    // There is no setup state: a fresh instance shows the same page as one in
    // use, and its first sign-in is a one-time code from the server shell.
    return (
      <LoginForm
        passkeysEnabled={data.passkeys_enabled}
        officialDockerImage={data.official_docker_image}
        oauthAuthorize={pathname === '/oauth/authorize'}
      />
    );
  }

  if (pathname === '/oauth/authorize') {
    return <OauthConsentPage />;
  }

  return <AdminShell username={data.username ?? 'admin'} agentation={data.agentation} />;
}

function isSessionQueryKey(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === sessionQuery.queryKey[0];
}

function AdminShell({
  username,
  agentation,
}: {
  readonly username: string;
  readonly agentation: boolean;
}): ReactElement {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const signOut = useMutation({
    mutationFn: logout,
    onSuccess: async () => {
      // Order matters: cancel in-flight protected fetches, drop every cached
      // entry EXCEPT the session query, then force the session query to
      // refetch (the same mechanism the global 401 handler uses) so the
      // AuthGate re-evaluates to `authenticated: false` before navigating
      // back to the root. clear()+setQueryData alone does not reliably
      // re-render the gate (the removed query's observer is not re-notified
      // by setQueryData), which is why the refetch is driven explicitly.
      // The session is gone either way, so a page's unsaved edits must not
      // hold the navigation (`ignoreBlocker`).
      await queryClient.cancelQueries();
      queryClient.removeQueries({ predicate: (query) => !isSessionQueryKey(query.queryKey) });
      queryClient.setQueryData(sessionQuery.queryKey, UNAUTHENTICATED_SESSION);
      await queryClient.invalidateQueries({ queryKey: sessionQuery.queryKey });
      await navigate({ to: '/', ignoreBlocker: true });
    },
    onError: async () => {
      // Local sign-out must not leave the user on a dead shell or an error
      // screen even when the logout request itself failed: drop protected
      // data and set the (still-live) session query to unauthenticated so the
      // AuthGate renders the login form immediately, without needing another
      // network round-trip.
      await queryClient.cancelQueries();
      queryClient.removeQueries({ predicate: (query) => !isSessionQueryKey(query.queryKey) });
      queryClient.setQueryData(sessionQuery.queryKey, UNAUTHENTICATED_SESSION);
      await navigate({ to: '/', ignoreBlocker: true });
    },
  });

  return (
    <>
      <AppShell username={username} onSignOut={() => signOut.mutate()} />
      {agentation ? (
        <Suspense fallback={null}>
          <AgentationToolbar />
        </Suspense>
      ) : null}
    </>
  );
}

/**
 * Fallback for errors that escape into the router. API failures are handled
 * per-page (useQuery error states) or by the global 401 handler in
 * lib/query-client.ts, so this only catches unexpected render/route errors.
 */
function RouteErrorFallback({ error }: ErrorComponentProps): ReactElement {
  const { t } = useTranslation();
  const message = error instanceof Error ? error.message : String(error);
  return (
    <Centered>
      {/* The marker is what tests look for: the copy is translated and shared with ordinary request errors. */}
      <section data-route-error className={css({ width: 'min(440px, 100%)' })}>
        <div className={css({ marginBlockEnd: '4' })}>
          <h2 className={css({ textStyle: 'heading-3' })}>{t('common.requestFailed')}</h2>
          <p className={css({ textStyle: 'small', color: 'text-muted' })}>{t('layout.routeError.description')}</p>
        </div>
        <div className={css({ display: 'flex', flexDirection: 'column', gap: '4' })}>
          <p className={css({ textStyle: 'small', color: 'text-muted', overflowWrap: 'anywhere' })}>{message}</p>
          <Button type="button" onClick={() => window.location.reload()}>
            {t('common.retry')}
          </Button>
        </div>
      </section>
    </Centered>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: AuthGate,
  errorComponent: RouteErrorFallback,
  // An unknown URL falls through the shell's outlet, so the 404 keeps the panel chrome.
  notFoundComponent: NotFound,
});
