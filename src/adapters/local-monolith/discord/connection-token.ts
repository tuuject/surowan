/**
 * What the running process knows about its Discord bot token.
 *
 * The resolution rules are shared by every host with a bot token (see
 * `platform/im-token.ts`); this module only names Discord's own field.
 */

import type { RawConfig } from '../../../platform/config/index.ts';
import { type ImTokenSource, imTokenIdentity, resolveImTokenSource } from '../../../platform/im-token.ts';
import type { SecretStore } from '../../../platform/secrets.ts';

export type DiscordTokenSource = ImTokenSource;

/** Resolves `discord.token`; see {@link resolveImTokenSource} for the three outcomes. */
export function resolveDiscordTokenSource(config: RawConfig, secrets: SecretStore): Promise<DiscordTokenSource> {
  return resolveImTokenSource(config.discord.token, secrets);
}

/**
 * A comparable identity for one source. A reload compares this instead of the
 * SecretRef so rotating a keychain entry is also noticed.
 */
export const discordTokenIdentity = imTokenIdentity;
