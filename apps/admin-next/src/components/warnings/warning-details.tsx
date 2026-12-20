import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { TechText } from '@/components/business';
import { AppLink } from '@/components/router-links';
import type { WarningItem } from '@/lib/api/warnings.ts';
import { formatTime } from '@/lib/format';

function numberVariable(variables: Readonly<Record<string, unknown>>, key: string): number | null {
  const value = variables[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function stringVariable(variables: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = variables[key];
  return typeof value === 'string' ? value : null;
}

function stringListVariable(variables: Readonly<Record<string, unknown>>, key: string): readonly string[] {
  const value = variables[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

interface UnavailableMcpServer {
  readonly alias: string;
  readonly errorCode: string | null;
  readonly nextReconnectAt: string | null;
}

/** `servers` arrives as plain JSON: every field is read defensively, never trusted. */
function unavailableMcpServers(variables: Readonly<Record<string, unknown>>): readonly UnavailableMcpServer[] {
  const value = variables.servers;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null) {
      return [];
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.alias !== 'string') {
      return [];
    }
    return [
      {
        alias: entry.alias,
        errorCode: typeof entry.error_code === 'string' ? entry.error_code : null,
        nextReconnectAt: typeof entry.next_reconnect_at === 'string' ? entry.next_reconnect_at : null,
      },
    ];
  });
}

function invalidApiKeyLabels(variables: Readonly<Record<string, unknown>>): readonly string[] {
  const value = variables.keys;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null || !('name' in item) || typeof item.name !== 'string') {
      return [];
    }
    return [item.name];
  });
}

/** `entries` arrives as plain JSON: every field is read defensively, never trusted. */
export function unknownTemplateEntries(variables: Readonly<Record<string, unknown>>): readonly {
  readonly layer: 'global' | 'group';
  readonly host: string | null;
  readonly chatId: string | null;
  readonly names: readonly string[];
}[] {
  const value = variables.entries;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null) {
      return [];
    }
    const entry = item as Record<string, unknown>;
    const layer = entry.layer === 'global' || entry.layer === 'group' ? entry.layer : null;
    const names = Array.isArray(entry.names)
      ? entry.names.filter((name): name is string => typeof name === 'string')
      : [];
    if (layer === null || names.length === 0) {
      return [];
    }
    return [
      {
        layer,
        host: typeof entry.host === 'string' ? entry.host : null,
        chatId: typeof entry.chat_id === 'string' ? entry.chat_id : null,
        names,
      },
    ];
  });
}

/** The body of one warning, rendered through the template for its code. */
export function WarningDetails({ warning }: { readonly warning: WarningItem }): ReactElement {
  const { t } = useTranslation();
  const { variables } = warning;
  const lastFailedAt = stringVariable(variables, 'last_failed_at');
  switch (warning.code) {
    case 'developer_payload_recording':
      return (
        <p className={css({ textStyle: 'body', color: 'text-muted' })}>
          {t('pages.warnings.codes.developer_payload_recording.body')}
        </p>
      );
    case 'agent_model_missing':
    case 'vision_model_missing': {
      const fields = stringListVariable(variables, 'missing_fields');
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t(`pages.warnings.codes.${warning.code}.body`)}
          </p>
          {fields.length > 0 ? (
            <p className={css({ textStyle: 'small', color: 'text-muted', fontFamily: 'mono' })}>
              {t('pages.warnings.missingFields', { fields: fields.join(', ') })}
            </p>
          ) : null}
        </div>
      );
    }
    case 'invocation_failure_rate': {
      const failed = numberVariable(variables, 'failed');
      const total = numberVariable(variables, 'total');
      const rate = numberVariable(variables, 'failure_rate');
      const threshold = numberVariable(variables, 'threshold');
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.invocation_failure_rate.body', {
              failed: failed ?? '—',
              total: total ?? '—',
              rate: rate === null ? '—' : Math.round(rate * 100),
              threshold: threshold === null ? '—' : Math.round(threshold * 100),
            })}
          </p>
          {lastFailedAt !== null ? (
            <p className={css({ textStyle: 'small', color: 'text-muted' })}>
              <Trans
                i18nKey="pages.warnings.lastFailedAt"
                values={{ time: formatTime(lastFailedAt) }}
                components={{ time: <TechText /> }}
              />
            </p>
          ) : null}
        </div>
      );
    }
    case 'admin_login_failures': {
      const failures = numberVariable(variables, 'consecutive_failures');
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.admin_login_failures.body', { count: failures ?? '—' })}
          </p>
          {lastFailedAt !== null ? (
            <p className={css({ textStyle: 'small', color: 'text-muted' })}>
              <Trans
                i18nKey="pages.warnings.lastFailedAt"
                values={{ time: formatTime(lastFailedAt) }}
                components={{ time: <TechText /> }}
              />
            </p>
          ) : null}
        </div>
      );
    }
    case 'telegram_network_error':
      return (
        <p className={css({ textStyle: 'body', color: 'text-muted' })}>
          {t('pages.warnings.codes.telegram_network_error.body')}
        </p>
      );
    case 'telegram_config_error': {
      const reason = stringVariable(variables, 'reason');
      const body =
        reason === 'unauthorized' || reason === 'conflict' || reason === 'token_unreadable'
          ? t(`pages.warnings.codes.telegram_config_error.body.${reason}`)
          : t('pages.warnings.codes.telegram_config_error.body.unknown');
      return <p className={css({ textStyle: 'body', color: 'text-muted' })}>{body}</p>;
    }
    case 'discord_network_error':
      return (
        <p className={css({ textStyle: 'body', color: 'text-muted' })}>
          {t('pages.warnings.codes.discord_network_error.body')}
        </p>
      );
    case 'discord_config_error': {
      const reason = stringVariable(variables, 'reason');
      const body =
        reason === 'unauthorized' ||
        reason === 'token_unreadable' ||
        reason === 'intent_missing' ||
        reason === 'gateway_refused'
          ? t(`pages.warnings.codes.discord_config_error.body.${reason}`)
          : t('pages.warnings.codes.discord_config_error.body.unknown');
      return <p className={css({ textStyle: 'body', color: 'text-muted' })}>{body}</p>;
    }
    case 'discord_send_max_text_length':
      return (
        <p className={css({ textStyle: 'body', color: 'text-muted' })}>
          {t('pages.warnings.codes.discord_send_max_text_length.body', {
            configured: numberVariable(variables, 'configured') ?? '—',
            limit: numberVariable(variables, 'limit') ?? '—',
          })}
        </p>
      );
    case 'prompt_template_unknown_variable': {
      const entries = unknownTemplateEntries(variables);
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.prompt_template_unknown_variable.body')}
          </p>
          {entries.map((entry) => {
            const renderScope = (item: ReturnType<typeof unknownTemplateEntries>[number]): ReactElement => {
              if (item.layer === 'global') {
                return <>{t('pages.warnings.templateVariablesGlobal')}</>;
              }
              const chatLabel = (
                <Trans
                  i18nKey="pages.warnings.templateVariablesChat"
                  values={{ chat: item.chatId ?? '—' }}
                  components={{ chat: <TechText /> }}
                />
              );
              return item.host === 'telegram' && item.chatId !== null ? (
                <AppLink
                  to="/prompts"
                  search={{ chat: item.chatId }}
                  className={css({ color: 'text-brand', textDecoration: 'underline' })}
                >
                  {chatLabel}
                </AppLink>
              ) : (
                chatLabel
              );
            };
            const scope = renderScope(entry);
            return (
              <div key={`${entry.layer}:${entry.host ?? ''}:${entry.chatId ?? ''}`}>
                <p
                  className={css({
                    textStyle: 'small',
                    color: 'text-muted',
                    fontFamily: 'mono',
                    overflowWrap: 'anywhere',
                  })}
                >
                  {scope} · {t('pages.warnings.unknownTemplateVariables', { names: entry.names.join(', ') })}
                </p>
                {entry.host === 'discord' ? (
                  <p className={css({ textStyle: 'small', color: 'text-muted' })}>
                    {t('pages.warnings.templateVariableDiscordHint')}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      );
    }
    case 'config_fields_deprecated': {
      const fields = stringListVariable(variables, 'fields');
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.config_fields_deprecated.body')}
          </p>
          {fields.length > 0 ? (
            <p className={css({ textStyle: 'small', color: 'text-muted', fontFamily: 'mono' })}>
              {t('pages.warnings.deprecatedConfigFields', { fields: fields.join(', ') })}
            </p>
          ) : null}
          {fields.includes('agent.send_empty_text_fallback_enabled') ? (
            <p className={css({ textStyle: 'small', color: 'text-muted' })}>
              {t('pages.warnings.codes.config_fields_deprecated.hint')}
            </p>
          ) : null}
        </div>
      );
    }
    case 'mcp_required_deprecated': {
      const aliases = stringListVariable(variables, 'aliases');
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.mcp_required_deprecated.body')}
          </p>
          {aliases.length > 0 ? (
            <p className={css({ textStyle: 'small', color: 'text-muted', fontFamily: 'mono' })}>
              {t('pages.warnings.mcpDeprecatedAliases', { aliases: aliases.join(', ') })}
            </p>
          ) : null}
        </div>
      );
    }
    case 'mcp_description_missing': {
      const aliases = stringListVariable(variables, 'aliases');
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.mcp_description_missing.body')}
          </p>
          {aliases.length > 0 ? (
            <p className={css({ textStyle: 'small', color: 'text-muted', fontFamily: 'mono' })}>
              <Trans
                i18nKey="pages.warnings.mcpUndescribedAliases"
                values={{ aliases: aliases.join(', ') }}
                components={{ aliases: <TechText /> }}
              />
            </p>
          ) : null}
        </div>
      );
    }
    case 'mcp_server_unavailable': {
      const servers = unavailableMcpServers(variables);
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.mcp_server_unavailable.body')}
          </p>
          {servers.map((server) => (
            <p key={server.alias} className={css({ textStyle: 'small', color: 'text-muted', fontFamily: 'mono' })}>
              {server.alias}
              {server.errorCode === null ? '' : ` · ${server.errorCode}`}
              {server.nextReconnectAt === null ? (
                ''
              ) : (
                <>
                  {' · '}
                  <Trans
                    i18nKey="pages.warnings.mcpNextReconnect"
                    values={{ time: formatTime(server.nextReconnectAt) }}
                    components={{ time: <TechText /> }}
                  />
                </>
              )}
            </p>
          ))}
        </div>
      );
    }
    case 'api_key_invalid_permissions': {
      const names = invalidApiKeyLabels(variables);
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.api_key_invalid_permissions.body')}
          </p>
          {names.length > 0 ? (
            <p className={css({ textStyle: 'small', color: 'text-muted', fontFamily: 'mono' })}>
              {t('pages.warnings.invalidApiKeys', { keys: names.join(', ') })}
            </p>
          ) : null}
        </div>
      );
    }
    default:
      return (
        <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
          <p className={css({ textStyle: 'body', color: 'text-muted' })}>
            {t('pages.warnings.codes.unknown.body', { code: warning.code })}
          </p>
          <pre
            className={css({
              textStyle: 'small',
              bg: 'surface-muted',
              maxHeight: '160px',
              overflow: 'auto',
              borderRadius: 'lg',
              padding: '2',
              whiteSpace: 'pre-wrap',
            })}
          >
            {JSON.stringify(warning.variables, null, 2)}
          </pre>
        </div>
      );
  }
}
