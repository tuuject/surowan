export const OAUTH_ACCESS_PREFIX = 'pwa_';
export const OAUTH_REFRESH_PREFIX = 'pwr_';
export const OAUTH_CODE_PREFIX = 'pwo_';
export const OAUTH_TOKEN_BYTES = 32;
export const ACCESS_TOKEN_TTL_MS = 60 * 60_000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;
export const AUTH_CODE_TTL_MS = 5 * 60_000;
export const CIMD_CACHE_MS = 10 * 60_000;
export const CIMD_MAX_BYTES = 16_384;
export const CIMD_TIMEOUT_MS = 5_000;
export const OAUTH_SCOPE_MCP = 'mcp';
export const OAUTH_SCOPE_OFFLINE = 'offline_access';
export const OAUTH_SCOPES_SUPPORTED = [OAUTH_SCOPE_MCP, OAUTH_SCOPE_OFFLINE] as const;

export type OauthFetch = (input: string, init?: RequestInit) => Promise<Response>;
