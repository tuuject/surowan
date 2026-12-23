import { OAUTH_SCOPE_MCP, OAUTH_SCOPES_SUPPORTED } from './constants.ts';

export function parseScope(raw: string | null): string {
  const requested = (raw ?? '')
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (requested.length === 0) {
    return OAUTH_SCOPE_MCP;
  }
  const unique = [...new Set(requested)];
  for (const scope of unique) {
    if (!(OAUTH_SCOPES_SUPPORTED as readonly string[]).includes(scope)) {
      throw new Error(`Unsupported scope: ${scope}`);
    }
  }
  if (!unique.includes(OAUTH_SCOPE_MCP)) {
    unique.unshift(OAUTH_SCOPE_MCP);
  }
  return unique.join(' ');
}
