/**
 * The pieces the Discord command tests share: the `INTERACTION_CREATE` payload
 * of a slash command as Discord sends it, the two members who run commands, and
 * readers over what the fake REST recorded.
 */
import type { GatewayInteractionCreateDispatchData } from 'discord-api-types/v10';
import { TEST_DISCORD_ADMIN_ID } from '../fixtures/discord-config.ts';
import { ALICE_ID, BOB_ID, CHANNEL_ID, type Chain, GUILD_ID } from './chain-fixtures.ts';
import { APPLICATION_ID } from './connection-fixtures.ts';

/** An administrator of the fixture deployment (`discord.admins`). */
export const ADMIN = { id: TEST_DISCORD_ADMIN_ID, username: 'admin', globalName: 'Admin' };
/** An ordinary member. */
export const BOB = { id: BOB_ID, username: 'bob', globalName: 'Bob' };
export const DENIED = '该命令仅对本 Bot 的管理员可用。';

/** The first callbacks the bot sent, one per interaction it acknowledged or refused. */
export const callbacks = (chain: Chain) =>
  chain.rest.interactions.flatMap((call) => (call.kind === 'respond' ? [call] : []));
/** The edits of deferred responses, which carry the command's answer. */
export const edits = (chain: Chain) => chain.rest.interactions.flatMap((call) => (call.kind === 'edit' ? [call] : []));
export const lastEdit = (chain: Chain): string => {
  const edit = edits(chain).at(-1);
  if (edit === undefined) {
    throw new Error('the bot never edited its response');
  }
  return edit.edit.content;
};

/** The names a `/help` reply lists, in order. */
export const listed = (reply: string): string[] =>
  reply.split('\n').flatMap((line) => {
    const match = /^\/([a-z_]+) — /.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });

export interface SlashOptions {
  readonly id?: string;
  readonly token?: string;
  readonly name: string;
  /** The command's string options, in order. */
  readonly options?: readonly { readonly name: string; readonly value: string }[];
  readonly channelId?: string;
  /** `null` builds a direct-message interaction, which has no guild. */
  readonly guildId?: string | null;
  readonly user?: { readonly id?: string; readonly username?: string; readonly globalName?: string | null };
  readonly nick?: string | null;
  /** Interaction type; 2 is a slash command, anything else is not one. */
  readonly type?: number;
}

let interactionCounter = 0;

/** A Gateway `INTERACTION_CREATE` payload for a slash command, shaped like Discord sends it. */
export function slashCommand(options: SlashOptions): GatewayInteractionCreateDispatchData {
  interactionCounter += 1;
  const user = options.user ?? {};
  const channelId = options.channelId ?? CHANNEL_ID;
  const payload = {
    id: options.id ?? (1_400_000_000_000_000_000n + BigInt(interactionCounter)).toString(),
    application_id: APPLICATION_ID,
    type: options.type ?? 2,
    token: options.token ?? `interaction-token-${interactionCounter}`,
    version: 1,
    channel_id: channelId,
    channel: { id: channelId, type: 0 },
    ...(options.guildId === null ? {} : { guild_id: options.guildId ?? GUILD_ID }),
    member: {
      user: {
        id: user.id ?? ALICE_ID,
        username: user.username ?? 'alice',
        discriminator: '0',
        global_name: user.globalName === undefined ? 'Alice' : user.globalName,
        avatar: null,
      },
      nick: options.nick ?? null,
      roles: [],
      permissions: '0',
      joined_at: new Date().toISOString(),
      deaf: false,
      mute: false,
      flags: 0,
    },
    data: {
      id: '1400000000000000100',
      name: options.name,
      type: 1,
      ...(options.options === undefined
        ? {}
        : { options: options.options.map((option) => ({ name: option.name, type: 3, value: option.value })) }),
    },
    locale: 'en-US',
    app_permissions: '0',
    entitlements: [],
    authorizing_integration_owners: {},
    context: 0,
  };
  return payload as unknown as GatewayInteractionCreateDispatchData;
}
