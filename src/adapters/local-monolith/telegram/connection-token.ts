/**
 * What the running process knows about its Telegram Bot Token.
 *
 * The resolution rules are shared by every host with a bot token (see
 * `platform/im-token.ts`); this module only names Telegram's own field.
 */

import type { RawConfig } from '../../../platform/config/index.ts';
import { type ImTokenSource, imTokenIdentity, resolveImTokenSource } from '../../../platform/im-token.ts';
import type { SecretStore } from '../../../platform/secrets.ts';

export type TelegramTokenSource = ImTokenSource;

/** Resolves `telegram.token`; see {@link resolveImTokenSource} for the three outcomes. */
export function resolveTelegramTokenSource(config: RawConfig, secrets: SecretStore): Promise<TelegramTokenSource> {
  return resolveImTokenSource(config.telegram.token, secrets);
}

/**
 * A comparable identity for one source. A reload compares this instead of the
 * SecretRef so rotating a keychain entry is also noticed.
 */
export const telegramTokenIdentity = imTokenIdentity;
