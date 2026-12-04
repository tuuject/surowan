/**
 * The doctor's Discord half: which token to probe, and what the probe asks Discord.
 * Kept beside `doctor.ts` the way `doctor-decisions.ts` is, so the run itself stays
 * the list of checks and each host's rules live in one place.
 */
import { resolveDiscordTokenSource } from './adapters/local-monolith/discord/connection-token.ts';
import {
  type DiscordProbeApi,
  type DiscordProbeResult,
  probeDiscord,
  restDiscordProbeApi,
} from './adapters/local-monolith/discord/probe.ts';
import type { RawConfig } from './platform/config/index.ts';
import type { SecretStore } from './platform/secrets.ts';

/**
 * What the doctor should probe for Discord, with the same three outcomes as
 * Telegram's: no token (a working deployment without Discord), a token that
 * resolves, and a SecretRef that cannot be read (a configuration error, never a
 * silent "disabled").
 */
export type DoctorDiscordSource = { readonly kind: 'disabled' } | { readonly kind: 'token'; readonly token: string };

export async function resolveDoctorDiscord(config: RawConfig, secrets: SecretStore): Promise<DoctorDiscordSource> {
  const source = await resolveDiscordTokenSource(config, secrets);
  switch (source.kind) {
    case 'disabled':
      return { kind: 'disabled' };
    case 'unreadable':
      throw new Error(`Discord token cannot be read: ${source.message}`);
    case 'token':
      return { kind: 'token', token: source.token };
  }
}

/** What stays true of a Discord setup whatever the probe finds: things only the Developer Portal or a server can fix. */
const DISCORD_STANDING_HINTS: readonly string[] = [
  'Leave the Interactions Endpoint URL of the application empty: Discord then sends slash commands over the Gateway this service already holds',
  'Give the bot View Channel, Send Messages, Read Message History and (for pictures) Attach Files in every configured channel; Discord does not report a missing channel permission here',
  'The same token may open several Gateway sessions: a second instance started from another configuration receives every event too',
];

export type DoctorDiscordReport =
  | { readonly status: 'disabled'; readonly hints: readonly string[] }
  | (DiscordProbeResult & { readonly status: 'connected'; readonly hints: readonly string[] });

/**
 * Asks Discord who the token is and whether the application is set up to run
 * here. A rejected token fails the doctor like Telegram's `getMe` does. So does
 * a missing Message Content intent: the Gateway would refuse the session, so the
 * service could never read a message. An Interactions Endpoint URL does not fail
 * it (messages still work); it is named in the hints, because commands would
 * silently never arrive.
 */
export async function probeDoctorDiscord(
  source: DoctorDiscordSource,
  createApi: (token: string) => DiscordProbeApi = restDiscordProbeApi,
  signal: AbortSignal = AbortSignal.timeout(30_000),
): Promise<DoctorDiscordReport> {
  if (source.kind === 'disabled') {
    return { status: 'disabled', hints: [] };
  }
  const result = await probeDiscord(createApi(source.token), signal);
  if (!result.messageContentIntent) {
    throw new Error(
      'The Discord application has no Message Content intent: switch it on under Bot > Privileged Gateway Intents in the Developer Portal, or the Gateway refuses the session',
    );
  }
  return {
    status: 'connected',
    ...result,
    hints: [
      ...(result.interactionsEndpointUrlSet
        ? [
            'The application has an Interactions Endpoint URL set: Discord sends slash commands there instead of the Gateway, so no command will reach this service until it is cleared',
          ]
        : []),
      ...DISCORD_STANDING_HINTS,
    ],
  };
}
