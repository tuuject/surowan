import { createFileRoute } from '@tanstack/react-router';
import OauthConsentPage from '@/pages/oauth-consent';

export const Route = createFileRoute('/oauth/authorize')({
  component: OauthConsentPage,
  validateSearch: (search: Record<string, unknown>) => search,
});
