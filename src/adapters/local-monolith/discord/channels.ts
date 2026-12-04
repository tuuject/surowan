/**
 * What the Gateway says about the guilds the bot is in, as far as Chats need it.
 *
 * A Chat is one Discord channel. Its guild and name arrive in `GUILD_CREATE`,
 * which the Gateway sends once per guild per session, long before (or after) a
 * channel is configured, so the directory remembers every channel it was told
 * about and applies what it knows to the configured ones: the guild goes into
 * the numbering state, the name into `chats.title`.
 *
 * It only ever updates a Chat row that exists. Creating one is ingestion's job
 * (the first message does it, and it also sets up the Chat's group-memory
 * lane), so the directory never creates a Chat as a side effect of a guild
 * listing.
 */

import { and, eq } from 'drizzle-orm';
import type { GatewayGuildCreateDispatchData } from 'discord-api-types/v10';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import { recordDiscordChatGuild } from '../../../store/discord-numbering.ts';
import { chats } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { DISCORD_HOST_KIND } from './identity.ts';

interface KnownChannel {
  readonly guildId: string;
  readonly name: string | null;
}

export class DiscordChannelDirectory {
  readonly #store: BusinessStore;
  readonly #configStore: RuntimeConfigurationStore;
  /** Every channel any guild of this session listed, by channel id. */
  readonly #known = new Map<string, KnownChannel>();

  constructor(store: BusinessStore, configStore: RuntimeConfigurationStore) {
    this.#store = store;
    this.#configStore = configStore;
  }

  /** Remembers a guild's channels and applies them to the configured ones. */
  recordGuild(guild: GatewayGuildCreateDispatchData): void {
    for (const channel of guild.channels ?? []) {
      this.#known.set(channel.id, { guildId: guild.id, name: channel.name ?? null });
    }
    this.apply();
  }

  /**
   * Writes the guild and title of every configured channel this session has
   * heard of and that already has a Chat row. Idempotent, so it also runs after
   * a configuration publish that added a channel: its guild listing is long gone.
   */
  apply(): number {
    let updated = 0;
    this.#store.transaction(() => {
      for (const configured of this.#configStore.current().config.discord.chats) {
        const known = this.#known.get(configured.id);
        if (known === undefined) {
          continue;
        }
        const row = this.#store.orm
          .select({ id: chats.id, title: chats.title })
          .from(chats)
          .where(and(eq(chats.hostKind, DISCORD_HOST_KIND), eq(chats.hostChatId, BigInt(configured.id))))
          .get();
        if (row === undefined) {
          continue;
        }
        recordDiscordChatGuild(this.#store.orm, row.id, BigInt(known.guildId));
        if (known.name !== null && row.title !== known.name) {
          this.#store.orm.update(chats).set({ title: known.name }).where(eq(chats.id, row.id)).run();
        }
        updated += 1;
      }
    });
    return updated;
  }
}
