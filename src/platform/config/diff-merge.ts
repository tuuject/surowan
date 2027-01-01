import type { ConfigChange, ConfigChangeKind } from './diff.ts';

/**
 * The hot whitelist and the field-level merge primitives shared by every
 * section of `diff.ts`. Keeping them here means each section module
 * (this one, the provider merge, the main composition) can import the same
 * classification rules without a cycle: only these types cross back, and they
 * are erased at runtime.
 */

/**
 * The hot whitelist. This module is the only place that defines it: every path
 * that is not listed here is restart-only, and a configuration field added to
 * the schema stays restart-only until it is listed.
 */
const HOT_PATHS: ReadonlySet<string> = new Set([
  'developer',
  'developer.record_model_payloads',
  'developer.record_agent_thinking',
  // Read by every session lookup of the panel; the page loads or drops the toolbar.
  'developer.agentation',
  // Read from the active snapshot by every metadata lookup of the panel.
  'models_dev',
  'models_dev.api_url',
  'agent.provider',
  'agent.model',
  'agent.system_prompt_file',
  'agent.thinking_level',
  'agent.context_stop_ratio',
  'agent.send_max_text_length',
  'agent.send_disallow_blank_lines',
  'agent.send_nudge_enabled',
  'agent.send_barrier_enabled',
  // Read from each invocation's snapshot when its tools are built.
  'agent.end_invocation_enabled',
  'agent.allow_reply_message_multiple_times',
  'agent.send_duplicate_guard_enabled',
  'agent.send_empty_text_strategy',
  'agent.send_empty_text_fallback_texts',
  // Deprecated and ignored: an edit applies like any hot field so it never
  // demands a restart, but nothing reads it — only the deprecation warnings
  // follow the active configuration.
  'agent.memory_ttl_warning_days',
  'agent.send_empty_text_fallback_enabled',
  'vision.background_sticker_concurrency',
  'agent.daily_budget',
  'agent.daily_budget.max_tokens',
  'agent.context',
  'agent.rate_limits',
  'agent.max_concurrency',
  'agent.history_messages',
  'vision.provider',
  'vision.model',
  'vision.thinking_level',
  'vision.max_output_tokens',
  'image',
  'dictionary',
  // The search section is read per invocation and per request; a reload that
  // changes it is published immediately, and availability transitions abort
  // running invocations from the composition root.
  'web_search',
  'tool_model',
  // Opaque to the core; a plugin service reads its entry whenever it needs it.
  'plugins',
  'telegram.admins',
  // Reconciled into the store when published; the live sticker worker fetches
  // added sets, and adding or removing a set aborts running Telegram
  // invocations from the composition root.
  'telegram.sticker_sets',
  // The connection manager owns the grammY instance and follows the resolved
  // token, so rotating or clearing it never needs a process restart.
  'telegram.token',
  // Read once when ingestion opens a batch and stored on its row; every later
  // bump and deferral reads the row. A reload therefore reaches the next
  // batch and never one already collecting.
  'telegram.bucket_window_seconds',
  'telegram.bucket_max_seconds',
  'telegram.bucket_bump_seconds',
  // Discord's section follows the same lifecycles as Telegram's for the fields
  // it shares: administrators are read when a command runs, the connection
  // manager owns the Gateway session and follows the resolved token, and the
  // three Bucket fields are stored on each Bucket row when it opens.
  'discord.admins',
  'discord.token',
  'discord.bucket_window_seconds',
  'discord.bucket_max_seconds',
  'discord.bucket_bump_seconds',
  // Both hosts' intake reads it from the published configuration for every
  // inbound message. A change stops that host's running invocations from the
  // composition root, so none keeps answering under the previous policy.
  'telegram.process_bot_messages',
  'discord.process_bot_messages',
  // The serve-side periodic retention sweep reads the published snapshot on
  // every run, so a changed window reaches the next cleanup.
  'retention.online_days',
]);

/**
 * `agent.context` and `agent.rate_limits` are hot as a whole; their fields are
 * listed for the report. Every provider field is hot — connection fields, the model list and
 * per-model paths, which are built dynamically — because a reload rebuilds the
 * model registry and publishes it with the configuration. The image section is
 * hot as a whole for the same reason: a reload re-resolves its SecretRefs and
 * republishes the image snapshot atomically.
 */
const HOT_PREFIXES: readonly string[] = [
  'agent.context.',
  'agent.rate_limits.',
  'providers.',
  'image.',
  'dictionary.',
  'web_search.',
  'tool_model.',
  'plugins.',
];

/**
 * `paths.backups` and `retention.backup_copies` are read only by `backup` and
 * the pre-migration backup rotation, so changes here are neither applied
 * immediately nor pending a restart.
 */
const OUTSIDE_SERVE_PATHS: ReadonlySet<string> = new Set(['paths.backups', 'retention.backup_copies']);

/**
 * Chat IDs appear verbatim in change paths: Telegram's include negative
 * supergroup IDs, Discord's are decimal Snowflake strings (never routed through
 * a number, so every digit survives). Per-Chat runtime policies resolve from the
 * published configuration, so every scalar below them is hot as well.
 */
const HOT_PARTICIPATION_PATHS = [
  /^telegram\.participation(\.|$)/,
  /^telegram\.chats\[-?\d+\]\.participation(\.|$)/,
  /^discord\.participation(\.|$)/,
  /^discord\.chats\[\d+\]\.participation(\.|$)/,
];
const HOT_GROUP_MEMORY_PATHS = [
  /^telegram\.chats\[-?\d+\]\.group_memory(\.|$)/,
  /^discord\.chats\[\d+\]\.group_memory(\.|$)/,
];
const HOT_CHAT_LANGUAGE_PATHS = [/^telegram\.chats\[-?\d+\]\.language$/, /^discord\.chats\[\d+\]\.language$/];
const HOT_PAUSE_BY_MEMBERS_PATHS = [
  /^telegram\.chats\[-?\d+\]\.pause_by_members$/,
  /^discord\.chats\[\d+\]\.pause_by_members$/,
];
const HOT_PROACTIVE_REPLY_PATHS = [
  /^telegram\.proactive_reply(\.|$)/,
  /^telegram\.chats\[-?\d+\]\.proactive_reply(\.|$)/,
];
/**
 * The entry gate resolves its whole settings object from the published
 * configuration before every decision, so a changed threshold, endpoint, model
 * or credential applies to the next batch without a restart.
 */
const HOT_DECISION_GATE_PATHS = [/^telegram\.decision_gate(\.|$)/, /^telegram\.chats\[-?\d+\]\.decision_gate(\.|$)/];
/**
 * The MCP section and every per-Chat binding below it. The MCP manager diffs
 * the server list by alias and the composition root runs the cutover that
 * stops the affected Chats before those instances move, so neither needs a
 * restart. A hot-added server that fails is published as `degraded` and
 * retried on its own backoff; `required` is deprecated and changes nothing.
 */
const HOT_MCP_PATHS = [/^mcp(\.|$)/, /^telegram\.chats\[-?\d+\]\.mcp(\.|$)/, /^discord\.chats\[\d+\]\.mcp(\.|$)/];

export function classify(path: string): ConfigChangeKind {
  if (OUTSIDE_SERVE_PATHS.has(path)) {
    return 'outside_serve';
  }
  if (HOT_PATHS.has(path) || HOT_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return 'hot';
  }
  // Participation schedules compile on demand from the published configuration
  // (`ParticipationRegistry.ruleFor`), so a changed schedule takes effect with
  // the next reload like a hot-added Chat. The object merges field by field,
  // so every path inside either level counts.
  if (HOT_PARTICIPATION_PATHS.some((pattern) => pattern.test(path))) {
    return 'hot';
  }
  // Group-memory enablement and idleness are read by the sleeping worker and the
  // recall tools from the published configuration, so a change applies without a
  // restart. Existing memories stay valid.
  if (HOT_GROUP_MEMORY_PATHS.some((pattern) => pattern.test(path))) {
    return 'hot';
  }
  // Command replies, the selected manual and product knowledge are read from
  // the published snapshot; a language edit or clear never needs a restart.
  if (HOT_CHAT_LANGUAGE_PATHS.some((pattern) => pattern.test(path))) {
    return 'hot';
  }
  // Who may run `/pause` is asked of the published configuration on every command.
  if (HOT_PAUSE_BY_MEMBERS_PATHS.some((pattern) => pattern.test(path))) {
    return 'hot';
  }
  // Same for spontaneous-participation tuning: the gate resolves the current
  // published values and resets a counter whose parameter set changed.
  if (HOT_PROACTIVE_REPLY_PATHS.some((pattern) => pattern.test(path))) {
    return 'hot';
  }
  // The gate re-reads the published section for every decision, so tuning it —
  // or rotating its credential reference — never needs a restart.
  if (HOT_DECISION_GATE_PATHS.some((pattern) => pattern.test(path))) {
    return 'hot';
  }
  // MCP servers and Chat bindings are reconciled from the published
  // configuration; a Chat whose tool set changes is cut over, not restarted.
  if (HOT_MCP_PATHS.some((pattern) => pattern.test(path))) {
    return 'hot';
  }
  return 'restart';
}

/** Structural equality that ignores object key order, unlike a JSON comparison. */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]));
  }
  if (isJsonObject(left) && isJsonObject(right)) {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]))
    );
  }
  return false;
}

export class ChangeRecorder {
  readonly #changes = new Map<string, ConfigChangeKind>();

  add(path: string, kind: ConfigChangeKind): void {
    if (!this.#changes.has(path)) {
      this.#changes.set(path, kind);
    }
  }

  changes(): readonly ConfigChange[] {
    return [...this.#changes.entries()]
      .map(([path, kind]) => ({ path, kind }))
      .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  }
}

/** Merges one field into a candidate record, honouring the whitelist. */
export function mergeField(
  active: Record<string, unknown>,
  file: Record<string, unknown>,
  target: Record<string, unknown>,
  key: string,
  path: string,
  recorder: ChangeRecorder,
): void {
  const hasActive = Object.hasOwn(active, key);
  const hasFile = Object.hasOwn(file, key);
  if (!hasActive && !hasFile) {
    return;
  }
  if (!hasFile) {
    const kind = classify(path);
    recorder.add(path, kind);
    if (kind === 'restart') {
      target[key] = active[key];
    } else {
      delete target[key];
    }
    return;
  }
  if (!hasActive) {
    const kind = classify(path);
    recorder.add(path, kind);
    if (kind !== 'restart') {
      target[key] = file[key];
    }
    return;
  }
  target[key] = mergeValue(active[key], file[key], path, recorder);
}

function mergeValue(activeValue: unknown, fileValue: unknown, path: string, recorder: ChangeRecorder): unknown {
  if (isJsonObject(activeValue) && isJsonObject(fileValue)) {
    return mergeObject(activeValue, fileValue, path, recorder);
  }
  if (deepEqual(activeValue, fileValue)) {
    return fileValue;
  }
  const kind = classify(path);
  recorder.add(path, kind);
  return kind === 'restart' ? activeValue : fileValue;
}

function mergeObject(
  active: Record<string, unknown>,
  file: Record<string, unknown>,
  path: string,
  recorder: ChangeRecorder,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of unionKeys(active, file)) {
    mergeField(active, file, result, key, `${path}.${key}`, recorder);
  }
  return result;
}

export function unionKeys(left: object, right: object): readonly string[] {
  return [...new Set([...Object.keys(left), ...Object.keys(right)])];
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
