export function isAllowedRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.hash !== '' || url.username !== '' || url.password !== '') {
      return false;
    }
    if (url.protocol === 'https:') {
      return url.hostname.length > 0;
    }
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

export function redirectUrisInclude(registered: readonly string[], requested: string): boolean {
  return registered.includes(requested);
}

export function appendRedirectParams(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}
