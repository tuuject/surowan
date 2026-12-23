/** Canonical MCP resource identifiers accepted for this panel origin. */
export function allowedResources(origin: string): readonly string[] {
  return [origin, `${origin}/mcp`];
}

export function canonicalResource(origin: string): string {
  return `${origin}/mcp`;
}

/** Whether a stored grant still names this panel; it stops doing so when `admin.public_url` moves to another origin. */
export function isCurrentResource(origin: string, resource: string): boolean {
  return allowedResources(origin).includes(resource);
}

export function normalizeResource(origin: string, raw: string | null): string {
  if (raw === null || raw.length === 0) {
    return canonicalResource(origin);
  }
  const allowed = allowedResources(origin);
  if (allowed.includes(raw)) {
    return raw === origin ? canonicalResource(origin) : raw;
  }
  throw new Error('resource must identify this MCP server');
}

export function resourceMetadataUrl(origin: string): string {
  return `${origin}/.well-known/oauth-protected-resource`;
}
