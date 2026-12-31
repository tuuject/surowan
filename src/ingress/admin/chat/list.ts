/**
 * `GET /api/chats`: one host's configured chats as the file saved them beside the
 * ones running, with the stored chat each resolves to. A Discord channel has no
 * Topics, proactive replies or entry gate, so those fields are absent from its
 * items rather than null.
 */
import { and, eq } from 'drizzle-orm';
import type {
  AgentSettings,
  DiscordFileChat,
  FileChat,
  FileConfig,
  RawConfig,
  TelegramSectionConfig,
} from '../../../platform/config/index.ts';
import { resolveAgentSettings } from '../../../platform/config/resolve.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import { resolveProactiveReply } from '../../../platform/proactive-reply.ts';
import { supportedThinkingLevels } from '../../../platform/thinking-levels.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import { chatMigrations, chats } from '../../../store/schema/index.ts';
import type { BusinessStore } from '../../../store/store.ts';
import { supervisedRestartEnabled } from '../providers/read.ts';

/** The API spells a missing identity field as `null`, never as an absent key. */
function agentSettingsView(
  config: { agent?: AgentSettings | null },
  chat?: Pick<FileChat | DiscordFileChat, 'provider' | 'model' | 'thinking_level'>,
) {
  const settings = resolveAgentSettings(config, chat);
  return {
    provider: settings.provider ?? null,
    model: settings.model ?? null,
    thinking_level: settings.thinking_level ?? null,
  };
}

function chatSettings(
  config: { agent?: AgentSettings | null; telegram?: Pick<TelegramSectionConfig, 'proactive_reply'> },
  chat: FileChat | undefined,
) {
  return chat === undefined
    ? null
    : {
        topic_ids: chat.topic_ids?.map(String) ?? null,
        language: chat.language ?? null,
        pause_by_members: chat.pause_by_members === true,
        provider: chat.provider ?? null,
        model: chat.model ?? null,
        thinking_level: chat.thinking_level ?? null,
        participation: chat.participation ?? null,
        group_memory: chat.group_memory ?? null,
        proactive_reply: chat.proactive_reply ?? null,
        effective_proactive_reply: resolveProactiveReply({ proactive_reply: config.telegram?.proactive_reply }, chat),
        decision_gate: chat.decision_gate ?? null,
        timezone: chat.timezone ?? null,
        mcp: chat.mcp ?? null,
        effective: agentSettingsView(config, chat),
      };
}

/**
 * One Discord channel's settings. It has no Topics, no proactive replies and no
 * entry gate, so those fields are absent rather than null: a client never reads
 * a Telegram-only setting off a Discord channel.
 */
function discordChatSettings(config: { agent?: AgentSettings | null }, chat: DiscordFileChat | undefined) {
  return chat === undefined
    ? null
    : {
        language: chat.language ?? null,
        pause_by_members: chat.pause_by_members === true,
        provider: chat.provider ?? null,
        model: chat.model ?? null,
        thinking_level: chat.thinking_level ?? null,
        participation: chat.participation ?? null,
        group_memory: chat.group_memory ?? null,
        timezone: chat.timezone ?? null,
        mcp: chat.mcp ?? null,
        effective: agentSettingsView(config, chat),
      };
}

/** What every host's chats list carries besides its own items: the file's model choices and revision. */
function chatsEnvelope(host: HostKind, file: FileConfig, revision: string, restartRequired: readonly string[]) {
  return {
    host_kind: host,
    revision,
    supervised: supervisedRestartEnabled(),
    restart_required: restartRequired,
    timezone: file.timezone,
    defaults: agentSettingsView(file),
    models: Object.entries(file.providers).flatMap(([provider, definition]) =>
      definition.models
        .filter((model) => model.input.includes('text'))
        .map((model) => ({
          provider,
          model: model.id,
          name: model.name ?? model.id,
          thinking_levels: supportedThinkingLevels(model),
        })),
    ),
  };
}

/**
 * The panel's chat list for one host (Telegram's unless asked otherwise): the
 * saved entries from the file beside the running ones, each with the stored chat
 * the entry resolves to so the panel can show its title.
 */
export function listChats(
  file: FileConfig,
  active: RawConfig,
  store: BusinessStore,
  revision: string,
  restartRequired: readonly string[],
  host: HostKind = 'telegram',
) {
  const envelope = chatsEnvelope(host, file, revision, restartRequired);
  switch (host) {
    case 'telegram': {
      const savedChats = new Map((file.telegram?.chats ?? []).map((chat) => [chat.id, chat]));
      const activeChats = new Map(active.telegram.chats.map((chat) => [chat.id, chat]));
      return {
        ...envelope,
        global_participation: file.telegram?.participation ?? null,
        global_proactive_reply: file.telegram?.proactive_reply ?? null,
        effective_global_proactive_reply: resolveProactiveReply({ proactive_reply: file.telegram?.proactive_reply }),
        items: [...new Set([...savedChats.keys(), ...activeChats.keys()])].map((id) => {
          const migration = store.orm
            .select()
            .from(chatMigrations)
            .where(eq(chatMigrations.oldChatId, BigInt(id)))
            .get();
          const runtimeId = migration?.newChatId ?? BigInt(id);
          const known = store.orm
            .select()
            .from(chats)
            .where(and(eq(chats.hostKind, 'telegram'), eq(chats.hostChatId, runtimeId)))
            .get();
          return {
            host_kind: 'telegram',
            id: String(id),
            runtime_chat_id: String(runtimeId),
            title: known?.title ?? null,
            type: known?.type ?? null,
            saved: chatSettings(file, savedChats.get(id)),
            active: chatSettings(active, activeChats.get(id)),
          };
        }),
      };
    }
    case 'discord': {
      const savedChats = new Map((file.discord?.chats ?? []).map((chat) => [chat.id, chat]));
      const activeChats = new Map(active.discord.chats.map((chat) => [chat.id, chat]));
      return {
        ...envelope,
        global_participation: file.discord?.participation ?? null,
        items: [...new Set([...savedChats.keys(), ...activeChats.keys()])].map((id) => {
          // A channel id is a string in the file and in the stored row alike; there are no migrations.
          const known = store.orm
            .select()
            .from(chats)
            .where(and(eq(chats.hostKind, 'discord'), eq(chats.hostChatId, BigInt(id))))
            .get();
          return {
            host_kind: 'discord',
            id,
            runtime_chat_id: id,
            title: known?.title ?? null,
            type: known?.type ?? null,
            saved: discordChatSettings(file, savedChats.get(id)),
            active: discordChatSettings(active, activeChats.get(id)),
          };
        }),
      };
    }
    case 'playground':
      throw new AdminQueryError('invalid_host', 'A Playground room has no configured chat entry');
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}
