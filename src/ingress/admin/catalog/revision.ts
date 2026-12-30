import type { EndpointSpec, HttpMethod } from '@surowan/admin-surface';

/**
 * Where the `If-Match` value of a write comes from.
 *
 * The MCP server reads a revision for its caller. A raw route never does: it
 * answers `400 revision_required`. `automatic` says whether a client can do that
 * read by itself: only then is `reads` a static request with no variables, which
 * the client executes as written and puts `value_field` into the header. When it
 * is false the client must ask its caller for the value, because the read depends
 * on which row or scope the caller is writing; `hint` then spells the steps out,
 * and `reads` stays empty so nobody executes a half-specified request.
 */

/** One read a caller makes before a write, and the fields it needs from the answer. */
export interface CatalogRevisionRead {
  readonly method: HttpMethod;
  /** The path below `/api`, with the placeholders the command's own path uses. */
  readonly path: string;
  readonly query: readonly { readonly key: string; readonly value: string }[];
  readonly fields: readonly string[];
}

export interface CatalogRevisionView {
  readonly kind: NonNullable<EndpointSpec['revision']>;
  /** Whether the client can produce the value with the reads below, without asking its caller. */
  readonly automatic: boolean;
  /** The request header the value travels in on the write. */
  readonly header: 'If-Match';
  /** The response field whose value goes into the header; `null` when only the caller knows it. */
  readonly value_field: string | null;
  /** The static reads to perform; empty unless `automatic` is true. */
  readonly reads: readonly CatalogRevisionRead[];
  readonly hint: string;
}

const PROMPT_HINT =
  'Read `GET /api/prompts/<scope>?source=file` and send its `content_hash` in `If-Match`. ' +
  '`source=file` is required: the write compares against the prompt file, and the default view reports the ' +
  'running prompt, which differs from the file when an edit was saved but not applied. ' +
  'A group scope adds `?chat=<id>` to both the read and the write; a global scope takes no `chat`.';

const RESTORE_HINT =
  "Read `GET /api/prompts/versions/<id>` for the version's `scope` and, when the scope is a group, its " +
  '`chat_id`. Then read the prompt view the same way — `GET /api/prompts/<scope>?source=file`, adding ' +
  '`?chat=<chat_id>` for a group and nothing for global — and send that `content_hash` in `If-Match`. ' +
  "The version's own `content_hash` is not the value to send.";

/** The revision description of one command, or `null` when the route needs none. */
export function revisionDetail(spec: EndpointSpec): CatalogRevisionView | null {
  switch (spec.revision) {
    case 'config':
      return {
        kind: 'config',
        automatic: true,
        header: 'If-Match',
        value_field: 'revision',
        reads: [{ method: 'GET', path: '/api/providers', query: [], fields: ['revision'] }],
        hint: 'Send it in `If-Match`. The route answers `400 revision_required` without it and never reads the revision for you.',
      };
    case 'prompt':
      return {
        kind: 'prompt',
        automatic: false,
        header: 'If-Match',
        value_field: 'content_hash',
        reads: [],
        hint: spec.command === 'prompt restore' ? RESTORE_HINT : PROMPT_HINT,
      };
    case 'entry':
      return {
        kind: 'entry',
        automatic: false,
        header: 'If-Match',
        value_field: null,
        reads: [],
        hint: "Only your last read of this row knows it: keep that row's revision and send it verbatim in `If-Match`. The route answers `400 revision_required` without it.",
      };
    default:
      return null;
  }
}
