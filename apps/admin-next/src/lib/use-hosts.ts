import { useQuery } from '@tanstack/react-query';
import { discordQuery } from './queries.ts';

/**
 * Whether the deployment has a Discord section. Lists that show one host at a
 * time offer the host switch only then, so a Telegram-only panel looks exactly
 * as it always did. A deployment that cannot answer (no config reloader) counts as no.
 */
export function useDiscordInUse(): boolean {
  const query = useQuery({ ...discordQuery, retry: false });
  return query.data?.discord_section_present === true;
}
