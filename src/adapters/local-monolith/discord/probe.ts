/**
 * What `doctor` asks Discord about a token: whose bot it is and what the
 * application behind it is allowed and set up to do.
 *
 * The connection itself learns the same things as a side effect of connecting;
 * the doctor wants them without opening a Gateway session, and wants a wrong
 * Developer Portal setting named before the service starts, not as a connection
 * state afterwards. Everything goes through {@link DiscordProbeApi}, so a test
 * substitutes it and nothing reaches the network.
 */

import { ApplicationFlags, Routes } from 'discord-api-types/v10';
import { type DiscordApplicationInfo, parseCurrentApplication, parseCurrentUser } from './payloads.ts';
import { createDiscordRest, type DiscordCurrentUser } from './transport.ts';

export type { DiscordApplicationInfo };

/** The two REST reads of a probe; the first is the token check every connection starts with. */
export interface DiscordProbeApi {
  getCurrentUser(signal: AbortSignal): Promise<DiscordCurrentUser>;
  getCurrentApplication(signal: AbortSignal): Promise<DiscordApplicationInfo>;
}

/** The real reads over one bot token. */
export function restDiscordProbeApi(token: string): DiscordProbeApi {
  const rest = createDiscordRest(token);
  return {
    getCurrentUser: async (signal) => {
      const user = parseCurrentUser(await rest.get(Routes.user('@me'), { signal }));
      return { id: user.id, username: user.username };
    },
    getCurrentApplication: async (signal) =>
      parseCurrentApplication(await rest.get(Routes.currentApplication(), { signal })),
  };
}

/**
 * The Message Content intent is a privileged one: the Gateway refuses a session
 * that asks for it (close code 4014) unless the application has it switched on
 * in the Developer Portal. The application reports it as one of two flags — the
 * limited one for a bot in fewer than 100 servers (the toggle on the Bot page),
 * the other once Discord has approved a larger one.
 */
export function hasMessageContentIntent(flags: number): boolean {
  return (flags & (ApplicationFlags.GatewayMessageContent | ApplicationFlags.GatewayMessageContentLimited)) !== 0;
}

export interface DiscordProbeResult {
  readonly botId: string;
  readonly botUsername: string;
  readonly applicationId: string;
  readonly messageContentIntent: boolean;
  /** An Interactions Endpoint URL is set, so Discord sends slash commands there and not to the Gateway. */
  readonly interactionsEndpointUrlSet: boolean;
}

export async function probeDiscord(api: DiscordProbeApi, signal: AbortSignal): Promise<DiscordProbeResult> {
  // The token check first: a rejected token should say so, not fail the application read.
  const user = await api.getCurrentUser(signal);
  const application = await api.getCurrentApplication(signal);
  return {
    botId: user.id,
    botUsername: user.username,
    applicationId: application.id,
    messageContentIntent: hasMessageContentIntent(application.flags),
    interactionsEndpointUrlSet: application.interactionsEndpointUrl !== null,
  };
}
