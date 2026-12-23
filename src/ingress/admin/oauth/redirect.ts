const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isAllowedRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.hash !== '' || url.username !== '' || url.password !== '') {
      return false;
    }
    if (url.protocol === 'https:') {
      return url.hostname.length > 0;
    }
    return isLoopback(url);
  } catch {
    return false;
  }
}

/**
 * Registered URIs match exactly, except for the port of an HTTP loopback URI:
 * a native client listens on whatever port the system hands it, so RFC 8252
 * section 7.3 requires accepting any. `localhost` gets the same treatment as the
 * IP literals because Claude Code publishes `http://localhost/callback` and then
 * redirects to `http://localhost:<port>/callback`. Host, path and query still
 * have to match.
 */
export function redirectUrisInclude(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) {
    return true;
  }
  const portless = withoutLoopbackPort(requested);
  return portless !== null && registered.some((uri) => withoutLoopbackPort(uri) === portless);
}

export function appendRedirectParams(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/** `null` for anything but an HTTP loopback URI, which only ever matches exactly. */
function withoutLoopbackPort(value: string): string | null {
  const url = URL.parse(value);
  if (url === null || !isLoopback(url)) {
    return null;
  }
  url.port = '';
  return url.href;
}
