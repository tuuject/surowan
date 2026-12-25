import { Button } from '@tuuject/koi-react/button';
import { ErrorIcon, WarningIcon } from '@tuuject/koi-react/icons';
import { css } from '@tuuject/koi-react/styled-system/css';
import { sizes } from '@tuuject/koi-tokens/dimensions';
import type { ReactElement } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { TechText, ToneBadge } from '@/components/business';
import { ButtonLink } from '@/components/router-links';
import type { EventWarning, WarningItem, WarningSeverity } from '@/lib/api/warnings.ts';
import { formatTime } from '@/lib/format';
import { stringVariable, unknownTemplateEntries, WarningDetails } from './warning-details.tsx';

function severityTone(severity: WarningSeverity): 'warning' | 'danger' {
  return severity === 'critical' ? 'danger' : 'warning';
}

function WarningAction({ warning }: { readonly warning: WarningItem }): ReactElement | null {
  const { t } = useTranslation();
  switch (warning.code) {
    case 'developer_payload_recording':
      return (
        <ButtonLink to="/developer" variant="outline" color="secondary">
          {t('pages.warnings.actions.openDeveloper')}
        </ButtonLink>
      );
    case 'agent_model_missing':
    case 'vision_model_missing':
      return (
        <ButtonLink to="/models" variant="outline" color="secondary">
          {t('pages.warnings.actions.openModels')}
        </ButtonLink>
      );
    case 'invocation_failure_rate':
      return (
        <ButtonLink to="/invocations" variant="outline" color="secondary">
          {t('pages.warnings.actions.openInvocations')}
        </ButtonLink>
      );
    case 'admin_login_failures':
      return (
        <ButtonLink to="/settings" variant="outline" color="secondary">
          {t('pages.warnings.actions.openSettings')}
        </ButtonLink>
      );
    case 'telegram_network_error':
    case 'telegram_config_error':
      return (
        <ButtonLink to="/telegram" variant="outline" color="secondary">
          {t('pages.warnings.actions.openTelegram')}
        </ButtonLink>
      );
    case 'discord_network_error':
    case 'discord_config_error':
      return (
        <ButtonLink to="/discord" variant="outline" color="secondary">
          {t('pages.warnings.actions.openDiscord')}
        </ButtonLink>
      );
    case 'discord_send_max_text_length':
      return (
        <ButtonLink to="/harness" variant="outline" color="secondary">
          {t('pages.warnings.actions.openHarness')}
        </ButtonLink>
      );
    case 'api_key_invalid_permissions':
      return (
        <ButtonLink to="/api-keys" variant="outline" color="secondary">
          {t('pages.warnings.actions.openApiKeys')}
        </ButtonLink>
      );
    case 'prompt_template_unknown_variable': {
      const editable = unknownTemplateEntries(warning.variables).filter(
        (entry) => entry.layer === 'global' || entry.host === 'telegram',
      );
      if (editable.length === 0) {
        return null;
      }
      const hasGlobal = editable.some((entry) => entry.layer === 'global');
      const telegramChatIds = editable.flatMap((entry) =>
        entry.host === 'telegram' && entry.chatId !== null ? [entry.chatId] : [],
      );
      const singleChatId = !hasGlobal && telegramChatIds.length === 1 ? telegramChatIds[0] : undefined;
      return singleChatId === undefined ? (
        <ButtonLink to="/prompts" variant="outline" color="secondary">
          {t('pages.warnings.actions.openPrompts')}
        </ButtonLink>
      ) : (
        <ButtonLink to="/prompts" search={{ chat: singleChatId }} variant="outline" color="secondary">
          {t('pages.warnings.actions.openPrompts')}
        </ButtonLink>
      );
    }
    case 'config_fields_deprecated':
    case 'mcp_required_deprecated':
    case 'mcp_server_unavailable':
      return (
        <ButtonLink to="/settings" variant="outline" color="secondary">
          {t('pages.warnings.actions.openSettings')}
        </ButtonLink>
      );
    case 'mcp_description_missing':
      return (
        <ButtonLink to="/mcp-servers" variant="outline" color="secondary">
          {t('pages.warnings.actions.openMcpServers')}
        </ButtonLink>
      );
    default:
      return null;
  }
}

/** Explicit cases keep the typed i18n catalog honest; unknown codes fall back to their raw variables. */
function WarningTitle({ warning }: { readonly warning: WarningItem }): ReactElement {
  const { t } = useTranslation();
  switch (warning.code) {
    case 'developer_payload_recording':
      return <>{t('pages.warnings.codes.developer_payload_recording.title')}</>;
    case 'agent_model_missing':
      return <>{t('pages.warnings.codes.agent_model_missing.title')}</>;
    case 'vision_model_missing':
      return <>{t('pages.warnings.codes.vision_model_missing.title')}</>;
    case 'invocation_failure_rate':
      return <>{t('pages.warnings.codes.invocation_failure_rate.title')}</>;
    case 'admin_login_failures':
      return <>{t('pages.warnings.codes.admin_login_failures.title')}</>;
    case 'telegram_network_error':
      return <>{t('pages.warnings.codes.telegram_network_error.title')}</>;
    case 'discord_network_error':
      return <>{t('pages.warnings.codes.discord_network_error.title')}</>;
    case 'discord_send_max_text_length':
      return <>{t('pages.warnings.codes.discord_send_max_text_length.title')}</>;
    case 'api_key_invalid_permissions':
      return <>{t('pages.warnings.codes.api_key_invalid_permissions.title')}</>;
    case 'config_fields_deprecated':
      return <>{t('pages.warnings.codes.config_fields_deprecated.title')}</>;
    case 'prompt_template_unknown_variable':
      return <>{t('pages.warnings.codes.prompt_template_unknown_variable.title')}</>;
    case 'mcp_required_deprecated':
      return <>{t('pages.warnings.codes.mcp_required_deprecated.title')}</>;
    case 'mcp_server_unavailable':
      return <>{t('pages.warnings.codes.mcp_server_unavailable.title')}</>;
    case 'mcp_description_missing':
      return <>{t('pages.warnings.codes.mcp_description_missing.title')}</>;
    case 'telegram_config_error': {
      const reason = stringVariable(warning.variables, 'reason');
      switch (reason) {
        case 'unauthorized':
          return <>{t('pages.warnings.codes.telegram_config_error.unauthorized')}</>;
        case 'conflict':
          return <>{t('pages.warnings.codes.telegram_config_error.conflict')}</>;
        case 'token_unreadable':
          return <>{t('pages.warnings.codes.telegram_config_error.token_unreadable')}</>;
        default:
          return <>{t('pages.warnings.codes.telegram_config_error.title')}</>;
      }
    }
    case 'discord_config_error': {
      const reason = stringVariable(warning.variables, 'reason');
      switch (reason) {
        case 'unauthorized':
          return <>{t('pages.warnings.codes.discord_config_error.unauthorized')}</>;
        case 'token_unreadable':
          return <>{t('pages.warnings.codes.discord_config_error.token_unreadable')}</>;
        case 'intent_missing':
          return <>{t('pages.warnings.codes.discord_config_error.intent_missing')}</>;
        case 'gateway_refused':
          return <>{t('pages.warnings.codes.discord_config_error.gateway_refused')}</>;
        default:
          return <>{t('pages.warnings.codes.discord_config_error.title')}</>;
      }
    }
    default:
      return <>{t('pages.warnings.codes.unknown.title', { code: warning.code })}</>;
  }
}

/**
 * One warning rendered through the template for its code. Variables are plain
 * data: every value is interpolated as text, never as HTML.
 */
export function WarningCard({
  warning,
  onMarkRead,
  pending = false,
}: {
  readonly warning: WarningItem;
  readonly onMarkRead?: (warning: EventWarning) => void;
  readonly pending?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const Icon = warning.severity === 'critical' ? ErrorIcon : WarningIcon;
  const event = warning.kind === 'event' ? warning : null;
  const unread = event !== null && event.read_at === null;
  return (
    <div className={css({ '& > :not(:last-child)': { marginBlockEnd: '2' }, paddingBlock: '3' })}>
      <div
        className={css({
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '3',
        })}
      >
        <div className={css({ display: 'flex', minWidth: '0', alignItems: 'flex-start', gap: '3' })}>
          <Icon
            size={sizes['icon-lg']}
            className={css({
              flexShrink: '0',
              marginBlockStart: '1px',
              color: warning.severity === 'critical' ? 'error-text' : 'warning-text',
            })}
          />
          <div className={css({ minWidth: '0', '& > :not(:last-child)': { marginBlockEnd: '1' } })}>
            <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
              <h3 className={css({ textStyle: 'label' })}>
                <WarningTitle warning={warning} />
              </h3>
              <ToneBadge tone={severityTone(warning.severity)}>
                {t(`pages.warnings.severity.${warning.severity}`)}
              </ToneBadge>
              {warning.kind === 'standing' ? <ToneBadge tone="info">{t('pages.warnings.standing')}</ToneBadge> : null}
              {unread ? <ToneBadge tone="warning">{t('pages.warnings.unread')}</ToneBadge> : null}
            </div>
            <WarningDetails warning={warning} />
          </div>
        </div>
        <div className={css({ display: 'flex', flexShrink: '0', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
          <WarningAction warning={warning} />
          {unread ? (
            <Button
              type="button"
              variant="ghost"
              color="secondary"
              disabled={pending}
              onClick={() => {
                if (event !== null) {
                  onMarkRead?.(event);
                }
              }}
            >
              {t('pages.warnings.markRead')}
            </Button>
          ) : null}
        </div>
      </div>
      {event !== null ? (
        <p
          className={css({
            display: 'flex',
            flexWrap: 'wrap',
            columnGap: '4',
            rowGap: '1',
            margin: '0',
            textStyle: 'small',
            color: 'text-muted',
          })}
        >
          <span>
            <Trans
              i18nKey="pages.warnings.createdAt"
              values={{ time: formatTime(event.created_at) }}
              components={{ time: <TechText /> }}
            />
          </span>
          <span>
            <Trans
              i18nKey="pages.warnings.updatedAt"
              values={{ time: formatTime(event.updated_at) }}
              components={{ time: <TechText /> }}
            />
          </span>
          {event.read_at === null ? null : (
            <span>
              <Trans
                i18nKey="pages.warnings.readAt"
                values={{ time: formatTime(event.read_at) }}
                components={{ time: <TechText /> }}
              />
            </span>
          )}
        </p>
      ) : null}
    </div>
  );
}
