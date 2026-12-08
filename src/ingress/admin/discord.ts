/**
 * `/api/discord`: the Discord connection state and the fields the panel owns in
 * the `discord` section — its Bot Token, the bucket timing and whether other
 * bots' messages are processed. The handler is the one both hosts' connection
 * pages share (`host-connection.ts`).
 *
 * There is no reconnect endpoint: the token is a hot field, so saving it hands
 * the new value to the connection manager at once, and clearing it stops the
 * connection without a warning.
 */
import Compile from 'typebox/compile';
import { ConfigSchema } from '../../platform/config/schema.ts';
import { createHostConnectionAdminHandler, type HostConnectionAdminDeps } from './host-connection.ts';

export type DiscordAdminDeps = HostConnectionAdminDeps;

const discordFields = ConfigSchema.properties.discord.properties;

export function createDiscordAdminHandler(deps: DiscordAdminDeps) {
  return createHostConnectionAdminHandler(
    {
      section: 'discord',
      label: 'Discord',
      sectionPresentKey: 'discord_section_present',
      keychainName: 'discord',
      bucketFields: {
        bucket_window_seconds: { validator: Compile(discordFields.bucket_window_seconds) },
        bucket_max_seconds: { validator: Compile(discordFields.bucket_max_seconds) },
        bucket_bump_seconds: { validator: Compile(discordFields.bucket_bump_seconds), absent: 0 },
      },
    },
    deps,
  );
}
