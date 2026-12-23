import type { HostKind } from '../host.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /**
   * Parsed JSON error body, when the response carried one. Endpoints whose
   * failures can leave data behind (prompt writes) read it for the extra
   * fields `call` cannot map onto code and message.
   */
  readonly payload: unknown;

  constructor(status: number, code: string, message: string, payload: unknown = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export interface SessionState {
  readonly authenticated: boolean;
  readonly username: string | null;
  readonly expires_at: string | null;
  /** Whether passkeys are enabled at all; gated by the `admin.public_url` config. */
  readonly passkeys_enabled: boolean;
  /** Whether MCP OAuth is enabled; gated by the same `admin.public_url` as passkeys. */
  readonly mcp_oauth_enabled: boolean;
  /** Only a real boolean when authenticated; null before setup / while signed out. */
  readonly has_password: boolean | null;
  /** Running the official Docker image, whose sign-in code command the login page can show verbatim. */
  readonly official_docker_image: boolean;
  /** The live `developer.agentation` switch; always false while signed out. */
  readonly agentation: boolean;
}

/**
 * One page of a snapshot listing. `as_of` names the snapshot: sending it back
 * keeps paging the same rows, and `new_count` counts the rows that arrived
 * after it. See `useSnapshotPages`.
 */
export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly as_of: string;
  readonly new_count: number;
}

export interface ChatSummary {
  readonly host_kind: HostKind;
  /** The Telegram chat id; `null` on every other host. */
  readonly telegram_chat_id: string | null;
  /** The id the chat's own host knows it by, as a decimal string. */
  readonly host_chat_id: string | null;
  readonly type: string;
  readonly title: string | null;
  readonly username?: string | null;
  readonly message_thread_id: number;
}

export interface ListFilters {
  readonly limit?: number;
  readonly offset?: number;
  /** Omitted takes a new snapshot. */
  readonly as_of?: string | undefined;
  readonly state?: string | undefined;
  readonly chat?: string | undefined;
  readonly host?: string | undefined;
  readonly set?: string | undefined;
  readonly search?: string | undefined;
  /** Exact model id recorded on the invocation's agent model calls. */
  readonly model?: string | undefined;
  readonly day?: string | undefined;
  readonly target?: string | undefined;
  /** Recurring alarms: `true` or `false`. */
  readonly enabled?: string | undefined;
  /** Costs: the purpose a charge is filed under. */
  readonly role?: string | undefined;
  /** Costs: `paid` or `free`. */
  readonly billing?: string | undefined;
}

export interface Credentials {
  readonly username: string;
  readonly password: string;
}

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, { credentials: 'same-origin', ...init });
  const text = await response.text();
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ApiError(response.status, 'invalid_response', 'Admin API returned a non-JSON response');
    }
  }
  if (!response.ok) {
    const body = payload as { error?: string; message?: string } | null;
    throw new ApiError(
      response.status,
      body?.error ?? 'request_failed',
      body?.message ?? `Admin API request failed with status ${response.status}`,
      payload,
    );
  }
  return payload as T;
}

export function listPath(path: string, filters: ListFilters): string {
  const params = new URLSearchParams();
  if (filters.limit !== undefined) {
    params.set('limit', String(filters.limit));
  }
  if (filters.offset !== undefined) {
    params.set('offset', String(filters.offset));
  }
  if (filters.as_of !== undefined) {
    params.set('as_of', filters.as_of);
  }
  for (const key of [
    'state',
    'chat',
    'host',
    'set',
    'search',
    'model',
    'day',
    'target',
    'enabled',
    'role',
    'billing',
  ] as const) {
    const value = filters[key];
    if (value !== undefined && value.length > 0) {
      params.set(key, value);
    }
  }
  const query = params.toString();
  return query.length === 0 ? path : `${path}?${query}`;
}

export function postJson<T>(path: string, body: unknown): Promise<T> {
  return call<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/**
 * Write requests carry the revision they were built against, so the server
 * rejects a write whose configuration has moved on (`409 config_conflict`)
 * instead of silently overwriting somebody else's edit.
 */
export function writeHeaders(revision: string): Record<string, string> {
  return { 'content-type': 'application/json', 'if-match': revision };
}
