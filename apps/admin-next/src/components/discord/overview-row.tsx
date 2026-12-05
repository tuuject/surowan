import { useQuery } from '@tanstack/react-query';
import { css } from '@tuuject/koi-react/styled-system/css';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { MonoValue } from '@/components/business';
import { DiscordStatusReason } from '@/components/discord/discord-status.tsx';
import { botLabel, ConnectionStatusBadge } from '@/components/telegram/telegram-status.tsx';
import { ApiError } from '@/lib/api/core.ts';
import { errorMessage } from '@/lib/errors';
import { discordQuery } from '@/lib/queries';

/**
 * The Discord line of the Overview's connection list (a `<dt>` and a `<dd>`).
 * Discord is optional: the line appears once the deployment has a Discord
 * section. Only "no Discord section" (and a panel that cannot read the
 * configuration at all) hides it; a failed read says so, and a failed poll
 * never leaves the last badge up as if it were current.
 */
export function DiscordOverviewRow(): ReactElement | null {
  const { t } = useTranslation();
  const discord = useQuery({ ...discordQuery, retry: false });
  const shown = discord.isError
    ? !(discord.error instanceof ApiError && discord.error.code === 'config_reload_unavailable')
    : discord.data !== undefined && (discord.data.discord_section_present || discord.data.status.status !== 'disabled');
  if (!shown) {
    return null;
  }
  return (
    <>
      <dt className={css({ color: 'text-muted', whiteSpace: 'nowrap' })}>{t('pages.overview.fieldDiscord')}</dt>
      <dd className={css({ margin: '0', minWidth: '0' })}>
        {discord.isError ? (
          <span className={css({ color: 'error-text', overflowWrap: 'anywhere' })}>{errorMessage(discord.error)}</span>
        ) : discord.data === undefined ? null : (
          <div className={css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2' })}>
            <ConnectionStatusBadge state={discord.data.status} />
            <DiscordStatusReason state={discord.data.status} />
            {discord.data.status.bot === undefined ? null : <MonoValue value={botLabel(discord.data.status.bot)} />}
          </div>
        )}
      </dd>
    </>
  );
}
