import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { DiscordConnectionState } from '@/lib/api/discord.ts';

/**
 * A config error's reason is the actionable half; other states have no extra
 * label. Each reason names what the operator has to change: the token, the
 * Message Content switch in the Developer Portal, or the application itself.
 */
export function DiscordStatusReason({ state }: { readonly state: DiscordConnectionState }): ReactElement | null {
  const { t } = useTranslation();
  if (state.status !== 'config_error') {
    return null;
  }
  return (
    <span className={css({ textStyle: 'body', color: 'text-muted' })}>{t(`pages.discord.reason.${state.reason}`)}</span>
  );
}
