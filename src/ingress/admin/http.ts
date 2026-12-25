import type { ServerType } from '@hono/node-server';

/**
 * Global trigger-keyword and per-Chat participation writes resend a whole
 * admin-authored keyword list. The configuration schema does not cap its length,
 * so a valid hand-written list can exceed the default 8 KiB body limit; 64 KiB
 * still keeps the request bounded while covering realistic lists.
 */
export const PARTICIPATION_BODY_MAX_BYTES = 64 * 1_024;
/**
 * The combined connection PATCH carries a full trigger-keyword list plus an
 * optional 4096-character token and the small scalar settings. A JSON client
 * may escape every token character as `\u00xx` (6 wire bytes each, up to
 * 24 KiB), so 32 KiB over the keyword-only limit still leaves room for the
 * other fields without losing the bound.
 */
export const CONNECTION_PATCH_BODY_MAX_BYTES = PARTICIPATION_BODY_MAX_BYTES + 32 * 1_024;
/**
 * The combined Chat PATCH carries the same keyword list plus the other parts
 * (settings, MCP bindings, the entry gate) and is bounded the same way: the
 * 64 KiB keyword limit plus room for the rest without losing the bound.
 */
export const CHAT_PATCH_BODY_MAX_BYTES = PARTICIPATION_BODY_MAX_BYTES + 32 * 1_024;

export function readCookie(request: Request, name: string): string {
  const header = request.headers.get('cookie');
  if (header === null) {
    return '';
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) {
      continue;
    }
    if (part.slice(0, separator).trim() !== name) {
      continue;
    }
    return part.slice(separator + 1).trim();
  }
  return '';
}

/** Extracts the host of an Origin header; `null` when it is not a valid origin. */
export function parseOriginHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

export function closeServer(server: ServerType): Promise<void> {
  // Only the plain HTTP server variant exposes closeAllConnections; the
  // adaptor never creates HTTP/2 servers in this project.
  if ('closeAllConnections' in server) {
    server.closeAllConnections();
  }
  return new Promise<void>((resolve) => server.close(() => resolve()));
}
