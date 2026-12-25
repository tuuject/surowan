import { SECURITY_HEADERS } from '../../../admin-api/http.ts';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
} as const;

export function oauthJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      ...CORS_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export function oauthError(error: string, description: string, status = 400): Response {
  return oauthJson({ error, error_description: description }, status);
}

export function oauthMethodNotAllowed(allow: string): Response {
  const response = oauthError('method_not_allowed', 'Unsupported method', 405);
  response.headers.set('allow', allow);
  return response;
}

export function oauthCorsPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: { ...SECURITY_HEADERS, ...CORS_HEADERS, 'cache-control': 'no-store' },
  });
}

export function oauthRedirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { ...SECURITY_HEADERS, location, 'cache-control': 'no-store' },
  });
}
