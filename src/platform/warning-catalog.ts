import { hostConfigured, type RawConfig } from './config/index.ts';
import {
  configuredPromptTemplateUnknownVariables,
  type PromptTemplateRedactor,
  type PromptTemplateUnknownVariableEntry,
} from './config/prompt-template-warnings.ts';
import { activeVisionModel } from './config/resolve.ts';
import { hostsWhere } from './host-profile.ts';
import type { ImConnectionRegistry } from './im-connection.ts';
import type { HostKind } from './im-host/identity.ts';
import { DISCORD_MAX_TEXT_LENGTH } from './im-host/policy.ts';

/**
 * The warning catalog is the stable contract between runtime modules and the
 * Admin Panel. A module records an event warning by code plus a JSON `variables`
 * object; the panel picks the template for that code and never evaluates the
 * variables as markup or code. Standing warnings are derived from the active
 * configuration on every read and are never persisted as history.
 */

export type WarningSeverity = 'warning' | 'critical';

export type WarningCategory = 'config' | 'developer' | 'models' | 'runtime' | 'security';

export type WarningKind = 'standing' | 'event';

export interface WarningDefinition {
  readonly kind: WarningKind;
  readonly category: WarningCategory;
  readonly severity: WarningSeverity;
}

export const WARNING_DEFINITIONS = {
  developer_payload_recording: { kind: 'standing', category: 'developer', severity: 'warning' },
  agent_model_missing: { kind: 'standing', category: 'models', severity: 'critical' },
  vision_model_missing: { kind: 'standing', category: 'models', severity: 'warning' },
  // A Telegram connection that is down or misconfigured is a live condition, not
  // an incident log: the warning exists exactly while the registry says so.
  telegram_network_error: { kind: 'standing', category: 'runtime', severity: 'warning' },
  telegram_config_error: { kind: 'standing', category: 'runtime', severity: 'critical' },
  // Discord's Gateway connection is a live condition on the same terms.
  discord_network_error: { kind: 'standing', category: 'runtime', severity: 'warning' },
  discord_config_error: { kind: 'standing', category: 'runtime', severity: 'critical' },
  // `agent.send_max_text_length` may be set up to 4096 for Telegram's sake, but Discord rejects a
  // message past 2000: a value above that is a setting the Discord side can never use.
  discord_send_max_text_length: { kind: 'standing', category: 'runtime', severity: 'warning' },
  api_key_invalid_permissions: { kind: 'standing', category: 'security', severity: 'warning' },
  // Deprecated file-level fields are accepted for upgrade compatibility; the
  // warning names them for as long as the active configuration keeps them.
  config_fields_deprecated: { kind: 'standing', category: 'developer', severity: 'warning' },
  // A mustache template name that resolves to nothing renders empty rather
  // than rejecting the config; the operator should see which prompts still
  // reference it so a typo does not silently drop a section or value.
  prompt_template_unknown_variable: { kind: 'standing', category: 'config', severity: 'warning' },
  // MCP availability is a live condition like the Telegram ones: the warnings
  // exist exactly while the live server states say so. `degraded` means an
  // attempt already failed, and `starting` warns only when it is a retry —
  // otherwise the warning would flicker off for every reconnect attempt.
  mcp_required_deprecated: { kind: 'standing', category: 'developer', severity: 'warning' },
  mcp_server_unavailable: { kind: 'standing', category: 'runtime', severity: 'warning' },
  // A progressive server without a description still works (the gateway falls
  // back to a few tool names), but the model can hardly tell what it is for.
  mcp_description_missing: { kind: 'standing', category: 'runtime', severity: 'warning' },
  invocation_failure_rate: { kind: 'event', category: 'runtime', severity: 'critical' },
  admin_login_failures: { kind: 'event', category: 'security', severity: 'warning' },
} as const satisfies Record<string, WarningDefinition>;

export type WarningCode = keyof typeof WARNING_DEFINITIONS;

export type EventWarningCode = {
  [Code in WarningCode]: (typeof WARNING_DEFINITIONS)[Code]['kind'] extends 'event' ? Code : never;
}[WarningCode];

export function warningDefinition(code: WarningCode): WarningDefinition {
  return WARNING_DEFINITIONS[code];
}

export interface StandingWarning {
  readonly kind: 'standing';
  readonly code: WarningCode;
  readonly category: WarningCategory;
  readonly severity: WarningSeverity;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly updated_at: string;
}

/** The number of recent terminal invocations the failure-rate warning samples. */
export const INVOCATION_FAILURE_SAMPLE_SIZE = 40;
/** Fewer terminal invocations than this past the sample floor never raise the warning. */
export const INVOCATION_FAILURE_MIN_SAMPLE = 20;
/** Failure rate above this fraction raises `invocation_failure_rate`. */
export const INVOCATION_FAILURE_RATE_THRESHOLD = 0.5;
/** Consecutive username/password failures that raise `admin_login_failures`. */
export const LOGIN_FAILURE_THRESHOLD = 5;
/** Default days a read warning is retained before cleanup. */
export const WARNING_READ_RETENTION_DAYS = 30;

const AGENT_MODEL_FIELDS = ['provider', 'model', 'thinking_level'] as const;
const VISION_MODEL_FIELDS = ['provider', 'model'] as const;

/**
 * Live per-alias availability the `mcp_server_unavailable` warning reads. This
 * is the manager's view, not the persisted `mcp_server_state` row: the table
 * keeps rows for aliases that left the configuration, and the warning must
 * only ever name aliases of the active one. Alias, internal error code and
 * times only — a server error message could carry secrets and is untrusted.
 */
export interface McpServerAvailability {
  readonly alias: string;
  readonly state: 'starting' | 'ready' | 'degraded' | 'stopped';
  readonly error_code: string | null;
  readonly next_reconnect_at: string | null;
  /**
   * True while `starting` is a reconnection attempt after a failure rather
   * than the first connect after boot: the outage already happened, so the
   * warning stays armed for the whole attempt instead of flickering off.
   */
  readonly retrying: boolean;
}

/**
 * Which hosts have a text limit below the shared setting's range, and the warning that says so. The map
 * is total over `HostKind` so a new host must state `null` rather than inherit another host's warning.
 */
const hostTextLimitWarnings: Record<HostKind, { code: WarningCode; limit: number } | null> = {
  telegram: null,
  discord: { code: 'discord_send_max_text_length', limit: DISCORD_MAX_TEXT_LENGTH },
  playground: null,
};

/**
 * Conditions that are true right now, in display order. A condition that clears
 * simply stops being returned; there is no resolved/opened history.
 */
export function standingWarnings(
  config: RawConfig,
  connections: Pick<ImConnectionRegistry, 'get'>,
  now = new Date(),
  mcp: readonly McpServerAvailability[] = [],
  redactor?: PromptTemplateRedactor,
): StandingWarning[] {
  const updatedAt = now.toISOString();
  const standing: StandingWarning[] = [];
  const entry = (code: WarningCode, variables: Readonly<Record<string, unknown>>): StandingWarning => {
    const definition = warningDefinition(code);
    return {
      kind: 'standing',
      code,
      category: definition.category,
      severity: definition.severity,
      variables,
      updated_at: updatedAt,
    };
  };
  if (config.developer.record_model_payloads) {
    standing.push(entry('developer_payload_recording', { enabled: true }));
  }
  const missingAgentFields = AGENT_MODEL_FIELDS.filter((field) => config.agent[field] === undefined);
  if (missingAgentFields.length > 0) {
    standing.push(entry('agent_model_missing', { missing_fields: missingAgentFields }));
  }
  if (activeVisionModel(config.vision) === undefined) {
    const missingVisionFields = VISION_MODEL_FIELDS.filter((field) => config.vision[field] === undefined);
    standing.push(entry('vision_model_missing', { missing_fields: missingVisionFields }));
  }
  // A disabled host connection is a deliberate choice, so it never warns. The
  // state itself carries whether the failure is unreachable or unusable
  // configuration. Each registry host owns its own warning names; the map is
  // total over HostKind so a new host must say `null` explicitly rather than
  // inheriting another host's warnings or breaking this endpoint at runtime.
  const connectionWarnings: Record<HostKind, { network: WarningCode; config: WarningCode } | null> = {
    telegram: { network: 'telegram_network_error', config: 'telegram_config_error' },
    discord: { network: 'discord_network_error', config: 'discord_config_error' },
    playground: null,
  };
  for (const host of hostsWhere((profile) => profile.connection === 'registry')) {
    const names = connectionWarnings[host];
    if (names === null) {
      continue;
    }
    const state = connections.get(host);
    if (state.status === 'network_error') {
      standing.push(entry(names.network, {}));
    }
    if (state.status === 'config_error') {
      standing.push(entry(names.config, { reason: state.reason }));
    }
  }
  // A host whose own limit is lower than the shared setting's ceiling says so when it is configured and
  // the setting is explicitly above it. An unset value follows each host's own limit and never warns.
  const configuredTextLength = config.agent.send_max_text_length;
  if (configuredTextLength !== undefined) {
    for (const host of hostsWhere((profile) => profile.connection === 'registry')) {
      const limit = hostTextLimitWarnings[host];
      if (limit !== null && hostConfigured(config, host) && configuredTextLength > limit.limit) {
        standing.push(entry(limit.code, { configured: configuredTextLength, limit: limit.limit }));
      }
    }
  }
  const deprecatedRequired = (config.mcp?.servers ?? [])
    .filter((server) => server.required !== undefined)
    .map((server) => server.alias);
  if (deprecatedRequired.length > 0) {
    standing.push(entry('mcp_required_deprecated', { aliases: deprecatedRequired }));
  }
  const undescribed = (config.mcp?.servers ?? [])
    .filter((server) => server.exposure === 'progressive' && server.description === undefined)
    .map((server) => server.alias);
  if (undescribed.length > 0) {
    standing.push(entry('mcp_description_missing', { aliases: undescribed }));
  }
  const deprecatedFields = config.deprecated_fields ?? [];
  if (deprecatedFields.length > 0) {
    standing.push(entry('config_fields_deprecated', { fields: deprecatedFields }));
  }
  // Unknown template names are not config errors, but they render as empty
  // text, so every layer and Chat with one is named while it stays in place.
  const unknownTemplates: readonly PromptTemplateUnknownVariableEntry[] = configuredPromptTemplateUnknownVariables(
    config,
    redactor,
  );
  if (unknownTemplates.length > 0) {
    standing.push(entry('prompt_template_unknown_variable', { entries: unknownTemplates }));
  }
  const live = new Map(mcp.map((server) => [server.alias, server]));
  const unavailable = (config.mcp?.servers ?? [])
    .map((server) => live.get(server.alias))
    .filter(
      (server): server is McpServerAvailability =>
        server !== undefined && (server.state === 'degraded' || server.retrying),
    );
  if (unavailable.length > 0) {
    standing.push(
      entry('mcp_server_unavailable', {
        servers: unavailable.map((server) => ({
          alias: server.alias,
          error_code: server.error_code,
          next_reconnect_at: server.next_reconnect_at,
        })),
      }),
    );
  }
  return standing;
}
