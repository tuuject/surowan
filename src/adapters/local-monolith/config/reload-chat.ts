import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import type { AgentSettings, DiscordFileChat, FileChat } from '../../../platform/config/index.ts';
import { DISCORD_ID_PATTERN } from '../../../platform/config/schema-sections.ts';
import type {
  ConfigApplyResult,
  ConfigEdit,
  ConfigErrorCode,
  ConfiguredChatTarget,
} from '../../../platform/config/write.ts';
import { hostExecutionProfile, MAX_SQLITE_ROW_ID } from '../../../platform/host-profile.ts';
import type { HostKind } from '../../../platform/im-host/identity.ts';
import type { RuntimeConfigurationStore } from '../../../platform/runtime-config.ts';
import type { SearchProviderRule } from '../../../platform/web-search.ts';
import { readConfigRevision } from './file.ts';
import { type LoadedConfig, loadConfig } from './index.ts';
import { messageOf } from './reload-apply.ts';

/**
 * Chat-scoped edits to the configuration file.
 *
 * Every writer reads the file under the reloader's lock, locates the Chat by
 * ID in its own host's section (array order may differ from the active
 * configuration), pins the revision and applies the result through the same
 * pipeline as any other write. The ID is compared as the section spells it, so
 * a Telegram number can never address a Discord channel or the reverse.
 */
export interface ChatWriteContext {
  readonly configPath: string;
  readonly store: RuntimeConfigurationStore;
  /** Options every read of the file shares; the provider set is part of validation. */
  loadOptions(): { readonly searchProviders?: readonly SearchProviderRule[] };
  writeAndApply(
    edits: readonly ConfigEdit[],
    expectedRevision: string | undefined,
    rejectedEvent?: string,
  ): Promise<ConfigApplyResult>;
  applyFile(): Promise<ConfigApplyResult>;
  /** A request refused before the file was written, logged under `event`. */
  reject(code: ConfigErrorCode, message: string, event?: string): ConfigApplyResult;
}

/** The file sections that hold configured Chats. */
type ChatSection = 'telegram' | 'discord';

interface LocatedChat {
  readonly section: ChatSection;
  readonly revision: string;
  readonly index: number;
  readonly chat: FileChat | DiscordFileChat;
}

/** The section that holds a host's Chats; a host whose chats are not configured has none. */
function sectionOf(host: HostKind): ChatSection | undefined {
  switch (host) {
    case 'telegram':
      return 'telegram';
    case 'discord':
      return 'discord';
    case 'playground':
      return undefined;
    default: {
      const unreachable: never = host;
      return unreachable;
    }
  }
}

/** What the running process lists in a section, for the "is it live" check. */
function runningChats(ctx: ChatWriteContext, section: ChatSection): readonly { readonly id: number | string }[] {
  const config = ctx.store.current().config;
  return section === 'telegram' ? config.telegram.chats : config.discord.chats;
}

function unconfiguredHost(ctx: ChatWriteContext, host: HostKind, rejectedEvent?: string): ConfigApplyResult {
  return ctx.reject('config_invalid', `The ${host} host has no configured Chats to write to`, rejectedEvent);
}

/**
 * How a member id is spelled in a section's `ignored_user_ids`, or `undefined`
 * when no member of that host can have it. Telegram lists numbers inside the
 * safe-integer range; Discord lists the Snowflake as a string, bounded by what
 * the store holds and by the id shape the schema accepts.
 */
function ignoredEntry(section: ChatSection, userId: bigint): number | string | undefined {
  switch (section) {
    case 'telegram':
      return userId > 0n && userId <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(userId) : undefined;
    case 'discord': {
      const id = userId.toString();
      return userId <= MAX_SQLITE_ROW_ID && new RegExp(DISCORD_ID_PATTERN).test(id) ? id : undefined;
    }
  }
}

/** The file's Chat entry located by configured ID, or the refusal to report. */
async function readChat(
  ctx: ChatWriteContext,
  target: ConfiguredChatTarget,
  rejectedEvent?: string,
): Promise<LocatedChat | ConfigApplyResult> {
  const section = sectionOf(target.hostKind);
  if (section === undefined) {
    return unconfiguredHost(ctx, target.hostKind, rejectedEvent);
  }
  let revision: string;
  let loaded: LoadedConfig;
  try {
    revision = await readConfigRevision(ctx.configPath);
    loaded = await loadConfig(ctx.configPath, ctx.loadOptions());
  } catch (error) {
    return ctx.reject('config_invalid', messageOf(error), rejectedEvent);
  }
  const chats: readonly (FileChat | DiscordFileChat)[] = loaded.fileConfig[section]?.chats ?? [];
  const index = chats.findIndex((chat) => chat.id === target.configuredChatId);
  const chat = chats[index];
  if (chat === undefined) {
    return ctx.reject(
      'config_invalid',
      `Chat ${target.configuredChatId} is no longer present in the configuration file`,
      rejectedEvent,
    );
  }
  return { section, revision, index, chat };
}

/** Telegram's `/allowlist`: the one write that adds a Chat. A Discord channel is added in the panel or the file. */
export async function addChatToFile(ctx: ChatWriteContext, configuredChatId: number): Promise<ConfigApplyResult> {
  if (!Number.isSafeInteger(configuredChatId) || configuredChatId === 0) {
    return ctx.reject('config_invalid', `Invalid Telegram chat ID: ${configuredChatId}`);
  }
  let revision: string;
  let loaded: LoadedConfig;
  try {
    revision = await readConfigRevision(ctx.configPath);
    loaded = await loadConfig(ctx.configPath, ctx.loadOptions());
  } catch (error) {
    return ctx.reject('config_invalid', messageOf(error));
  }
  const chats = loaded.fileConfig.telegram?.chats ?? [];
  if (chats.some((chat) => chat.id === configuredChatId)) {
    return await ctx.applyFile();
  }
  const edits: ConfigEdit[] = [{ path: ['telegram', 'chats', chats.length], value: { id: configuredChatId } }];
  return await ctx.writeAndApply(edits, revision);
}

/** The Chat both the running process and the file name, or the refusal to report. */
async function locateRunningChat(
  ctx: ChatWriteContext,
  target: ConfiguredChatTarget,
): Promise<LocatedChat | ConfigApplyResult> {
  const section = sectionOf(target.hostKind);
  if (section === undefined) {
    return unconfiguredHost(ctx, target.hostKind);
  }
  if (!runningChats(ctx, section).some((chat) => chat.id === target.configuredChatId)) {
    return ctx.reject('config_invalid', `Chat ${target.configuredChatId} is not configured in the running process`);
  }
  return await readChat(ctx, target);
}

/** Adds or removes the sender from one Chat's `ignored_user_ids`. */
export async function writeChatUserIgnored(
  ctx: ChatWriteContext,
  target: ConfiguredChatTarget,
  userId: bigint,
  ignored: boolean,
): Promise<ConfigApplyResult> {
  const section = sectionOf(target.hostKind);
  if (section === undefined) {
    return unconfiguredHost(ctx, target.hostKind, 'config_write_failed');
  }
  const id = ignoredEntry(section, userId);
  if (id === undefined) {
    return ctx.reject(
      'config_invalid',
      `Invalid ${hostExecutionProfile(target.hostKind).wording.platform} user ID: ${userId}`,
      'config_write_failed',
    );
  }
  if (!runningChats(ctx, section).some((chat) => chat.id === target.configuredChatId)) {
    return ctx.reject(
      'config_invalid',
      `Chat ${target.configuredChatId} is not configured in the running process`,
      'config_write_failed',
    );
  }
  const located = await readChat(ctx, target, 'config_write_failed');
  if (!('chat' in located)) {
    return located;
  }
  const ids: readonly (number | string)[] = located.chat.ignored_user_ids ?? [];
  if (ids.includes(id) === ignored) {
    return await ctx.applyFile();
  }
  return await ctx.writeAndApply(
    [
      {
        path: [located.section, 'chats', located.index, 'ignored_user_ids'],
        value: ignored ? [...ids, id] : ids.filter((entry) => entry !== id),
      },
    ],
    located.revision,
  );
}

/** Rewrites `provider`, `model` and `thinking_level` of one Chat; `null` removes all three. */
export async function writeChatSettings(
  ctx: ChatWriteContext,
  target: ConfiguredChatTarget,
  settings: AgentSettings | null,
): Promise<ConfigApplyResult> {
  const located = await locateRunningChat(ctx, target);
  if (!('chat' in located)) {
    return located;
  }
  const edits: ConfigEdit[] = [];
  for (const key of ['provider', 'model', 'thinking_level'] as const) {
    const value = settings?.[key];
    if (located.chat[key] !== value) {
      edits.push({ path: [located.section, 'chats', located.index, key], value });
    }
  }
  return edits.length === 0
    ? await ctx.applyFile()
    : await ctx.writeAndApply(edits, located.revision, 'model_switch_failed');
}

/**
 * Rewrites one Chat's `thinking_level`. `level` undefined removes the override,
 * which needs an explicit absent value: the edit must delete the key, not store
 * `null`, because `thinking_level` has no null form in the configuration schema.
 */
export async function writeChatThinkingLevel(
  ctx: ChatWriteContext,
  target: ConfiguredChatTarget,
  level: ModelThinkingLevel | undefined,
): Promise<ConfigApplyResult> {
  const located = await locateRunningChat(ctx, target);
  if (!('chat' in located)) {
    return located;
  }
  // An equal value still applies the file, which publishes other pending hot
  // changes; an absent value has no key to delete and writes nothing.
  if (located.chat.thinking_level === level) {
    return await ctx.applyFile();
  }
  return await ctx.writeAndApply(
    [{ path: [located.section, 'chats', located.index, 'thinking_level'], value: level }],
    located.revision,
  );
}
