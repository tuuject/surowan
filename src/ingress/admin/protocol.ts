/**
 * The server protocol version: the one number a thin client compares against
 * the version it was built for, so a mismatch is reported instead of guessed
 * at.
 *
 * It covers every primitive the client depends on — the catalog's answer shape,
 * the Help Center routes, the display document and its negotiation, the
 * programmatic credential auth (an API key and the paired-client signature
 * format), the shape of an error answer, and the execution conventions such as
 * `If-Match` and confirmation. Adding a route, an optional field, a display
 * declaration or a catalog group does not raise it: an older client still
 * parses the answer. Only a change that makes an existing client parse the
 * answer wrongly raises it — a renamed or reinterpreted field, a different
 * negotiation, a different signature canonical string.
 *
 * Clients are released on their own schedule, so this number is deliberately
 * not the server version: it moves only when the API's primitives break.
 */
export const SERVER_PROTOCOL_VERSION = 1;

/**
 * Every `/api` answer carries the version here, in one place outside the route
 * dispatch: a client that is too new for this server learns it from a `401`, a
 * `403` or a `400` as well, and one that is too old learns it from any request
 * that succeeds. The body of a catalog answer repeats it as `protocol_version`;
 * the header is the promise, because a refusal has no version field.
 */
export const PROTOCOL_VERSION_HEADER = 'x-surowan-protocol-version';

/**
 * Stamps the version onto an answer.
 *
 * A response built by `Response.redirect` or returned by `fetch` has immutable
 * headers, and setting one throws — which would turn a stamp into a `500`. Such
 * a response is copied instead, so the stamp can never be the reason a request
 * fails.
 */
export function withProtocolVersion(response: Response): Response {
  try {
    response.headers.set(PROTOCOL_VERSION_HEADER, String(SERVER_PROTOCOL_VERSION));
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set(PROTOCOL_VERSION_HEADER, String(SERVER_PROTOCOL_VERSION));
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}
