/**
 * What the Gateway says about the guilds the bot is in, as far as Chats need it.
 *
 * A Chat is one Discord channel. Its guild, name and type arrive in
 * `GUILD_CREATE` (once per guild per session) and in `CHANNEL_CREATE` /
 * `CHANNEL_UPDATE` afterwards, so the directory remembers every channel it was
 * told about and applies what it knows to the configured ones: the guild goes
 * into the numbering state, the name into `chats.title`. Ingestion asks it what
 * kind of channel a configured id is, since a message does not say.
 *
 * The directory belongs to one Gateway session. A fresh `READY` starts a new
 * session on Discord's side, so everything remembered is dropped and the guild
 * listings that follow rebuild it; a `RESUMED` keeps what it has. A guild the
 * bot was removed from (`GUILD_DELETE` without `unavailable`) takes its channels
 * with it, and one Discord merely lost for a moment keeps them.
 *
 * It only ever updates a Chat row that exists. Creating one is ingestion's job
 * (the first message does it, and it also sets up the Chat's group-memory
 * lane), so the directory never creates a Chat as a side effect of a guild
 * listing. Every payload is validated first (`payloads.ts`); a malformed one
 * changes nothing.
 */

import { and, eq } from 'drizzle-orm';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import { recordDiscordChatGuild } from '../../../store/discord-numbering.ts';
import { chats } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { DISCORD_HOST_KIND } from './identity.ts';
import {
  type DiscordChannelInfo,
  parseChannelId,
  parseGuildChannel,
  parseGuildCreate,
  parseGuildDelete,
  snowflakeToBigInt,
} from './payloads.ts';

interface KnownChannel {
  readonly guildId: string;
  readonly type: number;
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

  /**
   * Remembers a guild's channels (replacing what an earlier listing of the same
   * guild said) and applies them to the configured ones. Throws
   * `DiscordPayloadError` for a guild whose own id is unusable; a malformed
   * channel entry is skipped and counted in the returned `dropped`.
   */
  recordGuild(data: unknown): { readonly dropped: number } {
    const guild = parseGuildCreate(data);
    this.#evictGuild(guild.guildId);
    for (const channel of guild.channels) {
      this.#known.set(channel.id, { guildId: guild.guildId, type: channel.type, name: channel.name });
    }
    this.apply();
    return { dropped: guild.dropped };
  }

  /** A channel created or changed after the listing; a rename reaches the Chat's title. */
  recordChannel(data: unknown): void {
    const { guildId, channel } = parseGuildChannel(data);
    this.#known.set(channel.id, { guildId, type: channel.type, name: channel.name });
    this.apply();
  }

  /** A channel that no longer exists. Its Chat row, if any, is the operator's to remove. */
  removeChannel(data: unknown): void {
    this.#known.delete(parseChannelId(data));
  }

  /**
   * A guild left the session. Only a permanent removal forgets its channels:
   * `unavailable` is Discord losing the guild for a moment, and it comes back.
   */
  removeGuild(data: unknown): void {
    const { guildId, unavailable } = parseGuildDelete(data);
    if (!unavailable) {
      this.#evictGuild(guildId);
    }
  }

  /** Forgets everything: a fresh `READY` is a new session, whose guild listings follow. */
  reset(): void {
    this.#known.clear();
  }

  /** What the session knows about a channel, if it was ever listed. */
  channel(channelId: string): DiscordChannelInfo | undefined {
    const known = this.#known.get(channelId);
    return known === undefined ? undefined : { id: channelId, type: known.type, name: known.name };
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
        const channelId = snowflakeToBigInt(configured.id);
        const guildId = known === undefined ? undefined : snowflakeToBigInt(known.guildId);
        if (known === undefined || channelId === undefined || guildId === undefined) {
          continue;
        }
        const row = this.#store.orm
          .select({ id: chats.id, title: chats.title })
          .from(chats)
          .where(and(eq(chats.hostKind, DISCORD_HOST_KIND), eq(chats.hostChatId, channelId)))
          .get();
        if (row === undefined) {
          continue;
        }
        recordDiscordChatGuild(this.#store.orm, row.id, guildId);
        if (known.name !== null && row.title !== known.name) {
          this.#store.orm.update(chats).set({ title: known.name }).where(eq(chats.id, row.id)).run();
        }
        updated += 1;
      }
    });
    return updated;
  }

  #evictGuild(guildId: string): void {
    for (const [channelId, known] of this.#known) {
      if (known.guildId === guildId) {
        this.#known.delete(channelId);
      }
    }
  }
}
