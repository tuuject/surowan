import type { EndpointSpec, HttpMethod } from '@surowan/admin-surface';

/**
 * Where the `If-Match` value of a write comes from, described as the HTTP
 * requests that produce it.
 *
 * The MCP server reads a revision for its caller. A raw route never does: it
 * answers `400 revision_required`. So this is data a thin client can execute
 * rather than a sentence it has to interpret.
 */

/** One read a caller makes before a write, and the fields it needs from the answer. */
export interface CatalogRevisionRead {
  readonly method: HttpMethod;
  /** The path below `/api`, with the placeholders the command's own path uses. */
  readonly path: string;
  readonly query: readonly { readonly key: string; readonly value: string }[];
  readonly fields: readonly string[];
}

/**
 * Where the `If-Match` value of a write comes from, described as the HTTP
 * request that produces it. The MCP server reads a revision for its caller; a
 * raw route never does — it answers `400 revision_required` — so a client has to
 * perform these reads itself.
 */
export interface CatalogRevisionView {
  readonly kind: NonNullable<EndpointSpec['revision']>;
  /** The request header the value travels in on the write. */
  readonly header: 'If-Match';
  /** The response field whose value goes into the header; `null` for `entry`. */
  readonly value_field: string | null;
  /** The reads to make first, in order; empty when only the caller's last read knows the value. */
  readonly reads: readonly CatalogRevisionRead[];
  readonly hint: string;
}

/** The value a prompt write compares against: the prompt *file*, not the running prompt. */
function promptRevision(command: string): CatalogRevisionView {
  const promptView: CatalogRevisionRead = {
    method: 'GET',
    path: '/api/prompts/:scope',
    query: [{ key: 'source', value: 'file' }],
    fields: ['content_hash'],
  };
  const hint =
    'Send it in `If-Match`. `source=file` is required: the route compares against the prompt file, and the default view reports the running prompt, which differs from the file when an edit was saved but not applied. A group scope also needs `?chat=<id>` on both the read and the write.';
  if (command === 'prompt restore') {
    // The write restores a version of a prompt, so the scope and the chat come
    // from the version row before the current hash can be read.
    return {
      kind: 'prompt',
      header: 'If-Match',
      value_field: 'content_hash',
      reads: [
        { method: 'GET', path: '/api/prompts/versions/:id', query: [], fields: ['scope', 'chat_id'] },
        {
          ...promptView,
          query: [
            { key: 'source', value: 'file' },
            { key: 'chat', value: '<the version chat_id>' },
          ],
        },
      ],
      hint: `${hint} The version read supplies the scope and, for a group, the chat; the version's own \`content_hash\` is not the value to send.`,
    };
  }
  return {
    kind: 'prompt',
    header: 'If-Match',
    value_field: 'content_hash',
    reads: [promptView],
    hint,
  };
}

/** The revision description of one command, or `null` when the route needs none. */
export function revisionDetail(spec: EndpointSpec): CatalogRevisionView | null {
  switch (spec.revision) {
    case 'config':
      return {
        kind: 'config',
        header: 'If-Match',
        value_field: 'revision',
        reads: [{ method: 'GET', path: '/api/providers', query: [], fields: ['revision'] }],
        hint: 'Send it in `If-Match`. The route answers `400 revision_required` without it and never reads the revision for you.',
      };
    case 'prompt':
      return promptRevision(spec.command);
    case 'entry':
      return {
        kind: 'entry',
        header: 'If-Match',
        value_field: null,
        reads: [],
        hint: "Only your last read of this row knows it: keep that row's revision and send it verbatim in `If-Match`. The route answers `400 revision_required` without it.",
      };
    default:
      return null;
  }
}
