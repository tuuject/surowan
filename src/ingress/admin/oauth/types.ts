import type { Orm } from '../../../store/store.ts';
import type { ApiKeyMode, ApiKeyPermissions } from '../api-keys.ts';
import type { CimdTransport } from './cimd.ts';

export interface AuthenticatedOauthGrant {
  readonly id: bigint;
  readonly name: string;
  readonly permissions: ApiKeyPermissions;
  readonly mode: ApiKeyMode;
}

export interface OauthGrantItem {
  readonly id: string;
  readonly client_id: string;
  readonly client_name: string;
  readonly mode: ApiKeyMode;
  readonly scope: string;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
}

export interface OauthPendingRequest {
  readonly client_id: string;
  readonly client_name: string;
  readonly redirect_uri: string;
  readonly scope: string;
  readonly resource: string;
  readonly state: string | null;
}

export interface ResolvedClient {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
}

export interface OauthStore {
  readonly origin: string;
  readonly orm: Orm;
  readonly cimdTransport: CimdTransport;
  /** `web_fetch.allow_proxy_synthetic_addresses`: this host's DNS answers with fake-IP addresses. */
  readonly allowProxySynthetic: boolean;
}

export const OAUTH_MODES: readonly ApiKeyMode[] = ['read', 'read_write', 'read_paid', 'all'];
