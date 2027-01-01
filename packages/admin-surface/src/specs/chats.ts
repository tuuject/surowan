import type { EndpointSpec } from '../types.ts';

/**
 * Chats page: the allowlist, per-Chat model overrides, participation windows,
 * proactive reply and the group-memory switch. Every write is hot-applied and
 * pinned by the config revision.
 */
export const CHAT_SPECS: readonly EndpointSpec[] = [
  {
    command: 'chat list',
    method: 'GET',
    path: 'chats',
    params: ['host'],
    summary:
      'Show the configured Chats of one host (Telegram unless host is given), their saved/active settings and the global defaults',
  },
  {
    command: 'chat create',
    method: 'POST',
    path: 'chats',
    params: ['host'],
    body: true,
    revision: 'config',
    summary:
      'Add a Chat to the allowlist of host (Telegram unless given); a Discord channel id is a string and has no topic_ids',
  },
  {
    command: 'chat update',
    method: 'PUT',
    path: 'chats/:id',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    body: true,
    revision: 'config',
    summary:
      'Update the topics, language, pause_by_members (true lets every member of a group run /pause; /resume stays with the bot administrators), model override and thinking level of one Chat; omitting language or pause_by_members keeps the stored value and language null restores the default; a model change refused with model_in_use needs abort_running: true to stop the runs still on the old model',
  },
  {
    command: 'chat patch',
    method: 'PATCH',
    path: 'chats/:id',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    body: true,
    revision: 'config',
    summary:
      'Update several parts of one Chat in a single write: settings, participation, proactive_reply, decision_gate, group_memory and mcp; a top-level abort_running stops the runs still on the replaced model',
  },
  {
    command: 'chat delete',
    method: 'DELETE',
    path: 'chats/:id',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    revision: 'config',
    confirm: 'destructive',
    summary: 'Remove a Chat from the allowlist and delete all of its stored data',
  },
  {
    command: 'chat participation',
    method: 'PUT',
    path: 'chats/:id/participation',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    body: true,
    revision: 'config',
    summary:
      'Patch Chat participation: active_windows, trigger_keywords and ask_only (Telegram) or at_only (Discord); null removes an override',
  },
  {
    command: 'chat decision-gate',
    method: 'PUT',
    path: 'chats/:id/decision-gate',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    body: true,
    revision: 'config',
    summary:
      "Patch this Chat's entry gate override (behavior fields only, null removes one, removing all inherits the global section); Telegram only",
  },
  {
    command: 'chat proactive-reply',
    method: 'PUT',
    path: 'chats/:id/proactive-reply',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    body: true,
    revision: 'config',
    summary: 'Set the proactive reply override of one Chat (inherit, off or custom); Telegram only',
  },
  {
    command: 'chat mcp',
    method: 'PUT',
    path: 'chats/:id/mcp',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    body: true,
    revision: 'config',
    summary:
      'Set which MCP servers one Chat may call: inherit all, none, or explicit bindings (server plus optional tool narrowing)',
  },
  {
    command: 'chat group-memory',
    method: 'PUT',
    path: 'chats/:id/group-memory',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['host'],
    body: true,
    revision: 'config',
    summary:
      'Toggle group memory for one Chat and optionally set its idle minutes and the 30-hour clock of date searches (off, non_overlapping, overlapping)',
  },
];
