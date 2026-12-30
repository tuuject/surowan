import { findSurfaceSpec } from '@surowan/admin-surface';

import { DISPLAY_MEDIA_TYPE, type DisplayBlock } from './blocks.ts';
import { hasDisplayDeclaration, renderDisplay } from './declarations/index.ts';

/**
 * The generic display wrapper: one place, after the ordinary route dispatch,
 * that turns a JSON response into blocks when the caller asked for it.
 *
 * Being a wrapper rather than a per-route branch is what keeps the two answers
 * in step: a route with a declaration answers blocks, every other route answers
 * the JSON it always answered, and an error always answers its JSON error. The
 * request header is the only switch, so a caller that does not send it cannot
 * observe any difference at all.
 */

export { DISPLAY_HEADER_VALUE, DISPLAY_MEDIA_TYPE } from './blocks.ts';

/**
 * The media type anywhere in `Accept` selects blocks; its absence selects JSON.
 *
 * Each entry is compared as a whole media type, not as a substring, and an entry
 * whose `q` is zero is an explicit refusal rather than a selection.
 */
export function wantsDisplay(request: Request): boolean {
  const accept = request.headers.get('accept');
  if (accept === null) {
    return false;
  }
  return accept.split(',').some((entry) => {
    const [type, ...parameters] = entry.split(';').map((part) => part.trim().toLowerCase());
    if (type !== DISPLAY_MEDIA_TYPE) {
      return false;
    }
    // A quality value is `0` with up to three optional decimals, so `0`, `0.` and
    // `0.000` are all an explicit refusal.
    return !parameters.some((parameter) => /^q=0(?:\.0{0,3})?$/u.test(parameter));
  });
}

/**
 * Rewrites a successful JSON response into a display document when the route
 * declares one. The original response is returned untouched for every other
 * case — no declaration, an error, a non-JSON body — and a body that is not JSON
 * at all is left alone too, so a binary or text route cannot be mangled.
 */
export async function applyDisplay(
  request: Request,
  segments: readonly string[],
  response: Response,
): Promise<Response> {
  if (!wantsDisplay(request) || !response.ok) {
    return response;
  }
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) {
    return response;
  }
  const found = findSurfaceSpec(request.method, segments);
  // Decide from the command name before touching the body: a route without a
  // declaration is returned without buffering and parsing a response nobody reads.
  if (found === undefined || !hasDisplayDeclaration(found.spec.command)) {
    return response;
  }
  // Read from a clone, so a body that turns out not to be JSON can still be
  // returned as the response it was.
  const clone = response.clone();
  let body: unknown;
  try {
    body = await clone.json();
  } catch {
    return response;
  }
  const blocks = renderDisplay(found.spec.command, body);
  if (blocks === undefined) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set('content-type', `${DISPLAY_MEDIA_TYPE}; charset=utf-8`);
  headers.delete('content-length');
  return new Response(JSON.stringify({ blocks } satisfies { readonly blocks: readonly DisplayBlock[] }), {
    status: response.status,
    headers,
  });
}
