import type { ChatHost } from '../host.ts';
import { call, postJson, writeHeaders } from './core.ts';

/**
 * One whitelisted user as the API names it: Telegram keeps the field it had
 * before a second host existed, Discord names a Snowflake that is only ever a string.
 */
type BotAdminItem = { readonly telegram_user_id: string } | { readonly discord_user_id: string };

interface BotAdminResponse {
  readonly items: readonly BotAdminItem[];
  readonly revision: string;
}

/** One host's bot admin whitelist. */
export interface BotAdminList {
  /** The user IDs as decimal strings, never parsed as numbers. */
  readonly ids: readonly string[];
  /** SHA-256 of config.jsonc; writes have to echo it via `If-Match`. */
  readonly revision: string;
}

function toBotAdminList(response: BotAdminResponse): BotAdminList {
  return {
    ids: response.items.map((item) => ('discord_user_id' in item ? item.discord_user_id : item.telegram_user_id)),
    revision: response.revision,
  };
}

export type ApiKeyMode = 'read' | 'read_write' | 'read_paid' | 'all';

export interface ApiKeyPermissions {
  readonly read_all: boolean;
  readonly write_all: boolean;
  readonly execute_paid_operations: boolean;
}

export interface AdminApiKeyItem {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
  /** `null` when a database edit produced an illegal combination. */
  readonly mode: ApiKeyMode | null;
  readonly permissions: ApiKeyPermissions;
}

export interface AdminApiKeyList {
  readonly items: readonly AdminApiKeyItem[];
}

export interface CreatedAdminApiKey {
  readonly key: string;
  readonly item: AdminApiKeyItem;
}

export function listApiKeys(): Promise<AdminApiKeyList> {
  return call<AdminApiKeyList>('/api-keys');
}

export function createApiKey(name: string, mode: ApiKeyMode): Promise<CreatedAdminApiKey> {
  return call<CreatedAdminApiKey>('/api-keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, mode }),
  });
}

export function updateApiKeyMode(id: string, mode: ApiKeyMode): Promise<{ item: AdminApiKeyItem }> {
  return call<{ item: AdminApiKeyItem }>(`/api-keys/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
}

export function rotateApiKey(id: string): Promise<CreatedAdminApiKey> {
  return call<CreatedAdminApiKey>(`/api-keys/${encodeURIComponent(id)}/rotate`, { method: 'POST' });
}

export function revokeApiKey(id: string): Promise<{ status: string }> {
  return call<{ status: string }>(`/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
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

export function listOauthGrants(): Promise<{ readonly items: readonly OauthGrantItem[] }> {
  return call('/oauth/grants');
}

export function revokeOauthGrant(id: string): Promise<{ status: string }> {
  return call(`/oauth/grants/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getOauthPending(search: string): Promise<OauthPendingRequest> {
  return call(`/oauth/pending${search}`);
}

export function submitOauthConsent(body: Record<string, unknown>): Promise<{ readonly redirect: string }> {
  return postJson('/oauth/consent', body);
}

export async function listBotAdmins(host: ChatHost): Promise<BotAdminList> {
  return toBotAdminList(await call<BotAdminResponse>(`/admins?host=${host}`));
}

/** A Telegram ID goes out as the number its API has always taken; a Discord ID stays the string it is. */
export async function addBotAdmin(host: ChatHost, userId: string, revision: string): Promise<BotAdminList> {
  const body = host === 'discord' ? { discord_user_id: userId } : { telegram_user_id: Number(userId) };
  return toBotAdminList(
    await call<BotAdminResponse>(`/admins?host=${host}`, {
      method: 'POST',
      headers: writeHeaders(revision),
      body: JSON.stringify(body),
    }),
  );
}

export async function removeBotAdmin(host: ChatHost, userId: string, revision: string): Promise<BotAdminList> {
  return toBotAdminList(
    await call<BotAdminResponse>(`/admins/${encodeURIComponent(userId)}?host=${host}`, {
      method: 'DELETE',
      headers: writeHeaders(revision),
    }),
  );
}
