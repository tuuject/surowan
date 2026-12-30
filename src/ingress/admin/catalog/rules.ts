import type { EndpointSpec } from '@surowan/admin-surface';

/**
 * Two rules the surface table deliberately understates, shared by the API
 * catalog and the generated manual pages so they cannot drift apart.
 */

/** What a request body must carry. */
export type BodyKind = 'required' | 'optional' | 'none';

/**
 * Rows whose `EndpointSpec` states the CLI's body rule, not the HTTP one.
 * `body: 'optional'` only means the CLI may omit the body — it sends `{}` — so
 * each entry here was checked against the handler: both routes parse a JSON
 * object unconditionally and answer `400 invalid_body` to an empty request.
 */
export const HTTP_BODY_OVERRIDES: Readonly<Record<string, BodyKind>> = {
  'prompt restore': 'required',
  'image generation retry': 'required',
};

/** The body the spec declares, which is what the CLI and the MCP server send. */
export function bodyKind(spec: EndpointSpec): BodyKind {
  if (spec.body === true) {
    return 'required';
  }
  return spec.body === 'optional' ? 'optional' : 'none';
}

/** The body an HTTP caller must send for this command. */
export function httpBodyKind(spec: EndpointSpec, command: string): BodyKind {
  const override = HTTP_BODY_OVERRIDES[command];
  if (override !== undefined) {
    return override;
  }
  return spec.fixedBody === undefined ? bodyKind(spec) : 'required';
}

/**
 * Routes a panel session cannot reach, because only the programmatic dispatch
 * serves them: `GET /api/key` is answered by the credential gate itself, and
 * `POST /api/invocations/:id/replay` is dispatched only inside
 * `#authorizedRequest` (`src/ingress/admin/index.ts`). A cookie request gets
 * 404 / 405 for them, so the catalog names the credential class next to the
 * grant instead of pretending a session could call them.
 */
export const PROGRAMMATIC_ONLY_COMMANDS: ReadonlySet<string> = new Set(['key show', 'invocation replay']);
