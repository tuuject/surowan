import type { EndpointSpec } from '../types.ts';

/**
 * The panel's read-only audit pages and the invocation inspection/replay
 * surface. Every row belongs here so the MCP server, the API catalog and
 * API-key authorization all use the same table; the thin client calls these
 * routes through its generic `exec <method> <path>`.
 */
export const AUDIT_SPECS: readonly EndpointSpec[] = [
  {
    command: 'invocation list',
    method: 'GET',
    path: 'invocations',
    params: ['chat', 'state', 'host', 'model', 'search', 'at', 'from', 'to', 'limit', 'offset', 'as-of=as_of'],
    summary:
      'List invocations, optionally filtered by chat, state, host, model, message search or time; chat is a chat id of host (Telegram when none is named)',
  },
  {
    command: 'invocation show',
    method: 'GET',
    path: 'invocations/:id',
    positional: [{ name: 'id', kind: 'decimal' }],
    summary: 'Show one invocation with its model calls, tool calls, sends and context messages',
  },
  {
    command: 'invocation prompts',
    method: 'GET',
    path: 'invocations/:id/prompts',
    positional: [{ name: 'id', kind: 'decimal' }],
    summary: 'Show the current global/group prompt templates a replay of this invocation would use',
  },
  {
    command: 'invocation replay-preflight',
    method: 'GET',
    path: 'invocations/:id/replay-preflight',
    positional: [{ name: 'id', kind: 'decimal' }],
    params: ['before_send_id', 'provider', 'model', 'thinking_level'],
    summary: 'Check whether a replay is possible and report the scene, without calling a model',
  },
  {
    command: 'invocation media',
    method: 'GET',
    path: 'invocations/:id/media',
    positional: [{ name: 'id', kind: 'decimal' }],
    summary: 'List the media files the invocation snapshot authorizes',
  },
  {
    command: 'invocation media content',
    method: 'GET',
    path: 'invocations/:id/media/:media_id/content',
    positional: [
      { name: 'id', kind: 'decimal' },
      { name: 'media_id', kind: 'decimal' },
    ],
    params: ['variant'],
    response: 'binary',
    summary: 'Download one invocation media file as original or preview bytes',
  },
  {
    command: 'invocation replay',
    method: 'POST',
    path: 'invocations/:id/replay',
    positional: [{ name: 'id', kind: 'decimal' }],
    body: true,
    access: 'paid',
    confirm: 'paid',
    summary: 'Replay an invocation with the current configuration; calls a model and may incur charges',
  },
  {
    command: 'invocation resume',
    method: 'POST',
    path: 'invocations/:id/resume',
    positional: [{ name: 'id', kind: 'decimal' }],
    access: 'write+paid',
    confirm: 'paid',
    summary:
      'Resume the latest failed invocation of its conversation for real with the current configuration; the bot may send messages and incur charges',
  },
  {
    command: 'config view',
    method: 'GET',
    path: 'config/view',
    params: ['source'],
    summary: 'Read the redacted active or on-disk configuration',
  },
  {
    command: 'models list',
    method: 'GET',
    path: 'models',
    summary: 'List text models available from the active configuration',
  },
  {
    command: 'prompt global view',
    method: 'GET',
    path: 'prompts/global',
    params: ['source'],
    summary: 'Read the current global prompt template',
  },
  {
    command: 'prompt group view',
    method: 'GET',
    path: 'prompts/group',
    params: ['chat', 'source'],
    summary: 'Read the current group prompt template for a chat',
  },
  {
    command: 'key show',
    method: 'GET',
    path: 'key',
    summary: 'Show the current API key and the permissions it holds',
  },
  {
    command: 'version show',
    method: 'GET',
    path: 'version',
    summary: 'Show the running Surowan build version and release channel',
  },
  {
    command: 'invocation tool image',
    method: 'GET',
    path: 'invocations/:id/tools/:tool_call_id/images/:asset_id',
    positional: [
      { name: 'id', kind: 'decimal' },
      { name: 'tool_call_id', kind: 'text' },
      { name: 'asset_id', kind: 'text' },
    ],
    response: 'binary',
    summary: 'Read an image produced by a tool call in this invocation',
  },
  {
    command: 'context message image',
    method: 'GET',
    path: 'contexts/:conversation_id/messages/:seq/images/:asset_id',
    positional: [
      { name: 'conversation_id', kind: 'decimal' },
      { name: 'seq', kind: 'decimal' },
      { name: 'asset_id', kind: 'text' },
    ],
    response: 'binary',
    summary: 'Read an image attached to a retained context message',
  },
  {
    command: 'overview',
    method: 'GET',
    path: 'overview',
    summary: 'Show invocation/sticker state counts, top tools, usage and runtime status',
  },
  {
    command: 'usage',
    method: 'GET',
    path: 'usage',
    params: ['days'],
    summary: 'Show the daily usage series',
  },
  {
    command: 'cost list',
    method: 'GET',
    path: 'costs',
    params: ['role', 'model', 'host', 'chat', 'from', 'to', 'limit', 'offset', 'as-of=as_of'],
    summary:
      'List the permanent spending ledger newest first, with the total cost of the matching entries; links to purged invocations report available false',
  },
  {
    command: 'cost summary',
    method: 'GET',
    path: 'costs/summary',
    params: ['range', 'timezone'],
    summary:
      'Show spending over the last 24h, 7d, 14d or 30d in hourly or daily buckets, with totals by role and model',
  },
  {
    command: 'context list',
    method: 'GET',
    path: 'contexts',
    params: ['chat', 'host', 'limit', 'offset', 'as-of=as_of'],
    summary: 'List Conversation Contexts of one host (Telegram unless host is given)',
  },
  {
    command: 'context show',
    method: 'GET',
    path: 'contexts/:id',
    positional: [{ name: 'id', kind: 'decimal' }],
    summary: 'Show one Conversation Context with its retained messages and refs',
  },
  {
    command: 'message list',
    method: 'GET',
    path: 'messages',
    params: ['chat', 'host', 'search', 'limit', 'offset', 'as-of=as_of'],
    summary: 'List stored messages of one host (Telegram unless host is given)',
  },
  {
    command: 'message show',
    method: 'GET',
    path: 'messages/:id',
    positional: [{ name: 'id', kind: 'decimal' }],
    summary: 'Show one message with all of its revisions and media',
  },
  {
    command: 'sticker list',
    method: 'GET',
    path: 'stickers',
    params: ['sticker-set=set', 'state', 'search', 'limit', 'offset', 'as-of=as_of'],
    summary: 'List indexed stickers',
  },
  {
    command: 'alarm list',
    method: 'GET',
    path: 'alarms',
    params: ['state', 'chat', 'host', 'target', 'limit', 'offset', 'as-of=as_of'],
    summary: 'List Alarm projections of long-running tasks; chat is a chat id of host (Telegram when none is named)',
  },
];
