import type { Static } from 'typebox';
import { deprecatedConfigFields } from './deprecated.ts';
import { resolveAgentSection, resolveDiscordSection, resolveTelegramSection, resolveVisionSection } from './resolve.ts';
import type { ConfigSchema } from './schema.ts';
import type {
  CustomProviderApiSchema,
  ModelCompatSchema,
  ModelConfigSchema,
  SecretRefSchema,
  ThinkingLevelSchema,
  ToolSchemaKeywordsSchema,
} from './schema-model.ts';
import type {
  AgentSectionSchema,
  DecisionGateChatSchema,
  DecisionGateSchema,
  DictionaryInjectionModeSchema,
  DiscordParticipationSchema,
  EmptyTextSendStrategySchema,
  ParticipationSchema,
  ParticipationWindowSchema,
  ProactiveReplySchema,
  VisionSectionSchema,
} from './schema-sections.ts';

export type SecretRef = Static<typeof SecretRefSchema>;
export type ProviderApi = Static<typeof CustomProviderApiSchema>;
export type ModelCompatConfig = Static<typeof ModelCompatSchema>;
export type ThinkingLevelConfig = Static<typeof ThinkingLevelSchema>;
export type ModelFileConfig = Static<typeof ModelConfigSchema>;
export type AgentSectionConfig = Static<typeof AgentSectionSchema>;
export type EmptyTextSendStrategy = Static<typeof EmptyTextSendStrategySchema>;
export type VisionSectionConfig = Static<typeof VisionSectionSchema>;
export type FileConfig = Static<typeof ConfigSchema>;
/** The file layer may omit the whole section; everything inside it is required as before. */
export type TelegramSectionConfig = NonNullable<FileConfig['telegram']>;
export type FileChat = TelegramSectionConfig['chats'][number];
/** The file layer may omit the `discord` section too; inside a present one the required fields stay required. */
export type DiscordSectionConfig = NonNullable<FileConfig['discord']>;
export type DiscordFileChat = DiscordSectionConfig['chats'][number];
/**
 * The model identity triple as configured: every field may be absent, and only a
 * fully specified one can run an invocation (`completeAgentSettings` is the
 * gate). A Chat override may supply whichever fields the global section lacks.
 */
export type AgentSettings = Pick<AgentSectionConfig, 'provider' | 'model' | 'thinking_level'>;

/** All three identity fields present — the state in which invocations may start. */
export type ActiveAgentSettings = Required<AgentSettings>;

export type ToolSchemaKeywords = Static<typeof ToolSchemaKeywordsSchema>;

export type ProactiveReplyConfig = Static<typeof ProactiveReplySchema>;

/** The global `telegram.decision_gate` section as written; every field is optional. */
export type DecisionGateConfig = Static<typeof DecisionGateSchema>;
/** The per-Chat override: the behavior fields only, never the connection fields. */
export type DecisionGateChatConfig = Static<typeof DecisionGateChatSchema>;

export type DictionaryInjectionMode = Static<typeof DictionaryInjectionModeSchema>;

/**
 * The runtime half of the `agent` section: `resolveAgentSection` fills every
 * field that has a default, so consumers keep reading concrete values. The
 * identity triple and the send/memory toggles stay optional — an absent triple
 * means "no invocations", an absent toggle means "off" (or on, for the
 * duplicate-send guard).
 */
export interface AgentRuntimeConfig extends AgentSettings {
  readonly daily_budget: { readonly max_tokens: number };
  readonly max_concurrency: number;
  readonly context_stop_ratio: number;
  readonly history_messages: number;
  readonly send_max_text_length?: number;
  readonly send_disallow_blank_lines?: boolean;
  readonly send_nudge_enabled?: boolean;
  readonly send_barrier_enabled?: boolean;
  /** Exposes the `end_invocation` primitive; absent means off. */
  readonly end_invocation_enabled?: boolean;
  readonly allow_reply_message_multiple_times?: boolean;
  readonly send_duplicate_guard_enabled?: boolean;
  /** Always concrete after resolution: `reject` unless configured otherwise. */
  readonly send_empty_text_strategy: EmptyTextSendStrategy;
  readonly send_empty_text_fallback_texts: readonly string[];
  readonly context: {
    readonly retained_sends_target: number;
    readonly retained_sends_max: number;
    readonly hard_token_ratio: number;
    readonly ref_ttl_hours: number;
    readonly idle_grace_seconds: number;
    readonly max_wall_clock_seconds: number;
    readonly agent_cache_size: number;
  };
  readonly rate_limits: {
    readonly sends_per_window: number;
    readonly window_seconds: number;
    readonly turns_per_injection: number;
  };
  /** Path the prompt text was loaded from; informational, the text lives in `system_prompt`. */
  readonly system_prompt_file?: string;
}

/** The vision model pair as configured; analysis runs only when both are present. */
export interface VisionModelReference {
  readonly provider: string;
  readonly model: string;
}

/**
 * The runtime half of the `vision` section: every field with a default is
 * filled, and the provider/model pair stays optional — an absent or partial
 * pair means "no vision model".
 */
export interface VisionRuntimeConfig {
  provider?: string;
  model?: string;
  /** Absent means `defaultVisionThinkingLevel` of the model; only a reasoning model is sent an effort. */
  thinking_level?: ThinkingLevelConfig;
  max_output_tokens: number;
  max_concurrency: number;
  prompt_version: number;
  daily_budget: { max_tokens: number; max_images: number };
}

export type ParticipationConfig = Static<typeof ParticipationSchema>;
export type DiscordParticipationConfig = Static<typeof DiscordParticipationSchema>;
/**
 * The participation block of either host, as the host-neutral compile path
 * reads it. Each host's own field is absent on the other, so a reader can name
 * `ask_only` or `at_only` without narrowing first: the schemas keep them from
 * ever appearing together.
 */
export type HostParticipationConfig =
  | (ParticipationConfig & { readonly at_only?: undefined })
  | (DiscordParticipationConfig & { readonly ask_only?: undefined });
export type ParticipationWindowConfig = Static<typeof ParticipationWindowSchema>;
/** The panel section as the runtime reads it: `enabled` is always concrete. */
export type AdminRuntimeConfig = Omit<FileConfig['admin'], 'enabled'> & { readonly enabled: boolean };
/**
 * The runtime half of an optional `telegram` section. The section itself always
 * exists here so every consumer can keep reading `config.telegram.*`; an absent
 * file section resolves to `chats: []`, no token and the defaults below.
 */
export type TelegramRuntimeConfig = Omit<TelegramSectionConfig, 'chats'> & {
  chats: Array<Omit<FileChat, 'instructions_file'> & { instructions: string }>;
};
/**
 * The runtime half of an optional `discord` section, resolved like Telegram's:
 * always present, with `chats: []` and the documented defaults when the file
 * leaves it out. The Telegram-only chat fields exist as absent so a reader of a
 * host-neutral {@link ChatConfigEntry} needs no narrowing to look for them.
 */
export type DiscordRuntimeConfig = Omit<DiscordSectionConfig, 'chats'> & {
  chats: Array<
    Omit<DiscordFileChat, 'instructions_file'> & {
      instructions: string;
      readonly topic_ids?: undefined;
      readonly proactive_reply?: undefined;
      readonly decision_gate?: undefined;
    }
  >;
};
/**
 * `agent.system_prompt` and each chat's `instructions` hold the prompt files as
 * written, HTML comments included; `composeAgentPrompt` strips the comments
 * when it builds the agent's system prompt.
 */
export type RawConfig = Omit<FileConfig, 'agent' | 'vision' | 'telegram' | 'discord' | 'developer' | 'admin'> & {
  developer: { record_model_payloads: boolean; record_agent_thinking: boolean; agentation: boolean };
  agent: AgentRuntimeConfig & { readonly system_prompt: string };
  vision: VisionRuntimeConfig;
  telegram: TelegramRuntimeConfig;
  discord: DiscordRuntimeConfig;
  admin: AdminRuntimeConfig;
  /**
   * The deprecated file-level fields this generation carries, derived by
   * `assembleRawConfig` from `deprecatedConfigFields`. Derived metadata rather
   * than a configuration field: `standingWarnings` reads it for the
   * `config_fields_deprecated` warning, nothing else does.
   */
  readonly deprecated_fields?: readonly string[];
};
export type ImageConfig = RawConfig['image'];
export type ProviderConfig = RawConfig['providers'][string];
export type McpServerConfig = NonNullable<RawConfig['mcp']>['servers'][number];
/**
 * One configured chat entry of a config-sourced host. `id` is a number for
 * Telegram and a decimal string for Discord, so a host-neutral reader compares
 * it as `BigInt(entry.id)` and never converts it with `Number`.
 */
export type TelegramChatEntry = TelegramRuntimeConfig['chats'][number];
export type DiscordChatEntry = DiscordRuntimeConfig['chats'][number];
export type ChatConfigEntry = TelegramChatEntry | DiscordChatEntry;

/**
 * What a reader of the entry gate needs from a Chat entry: the override as
 * Telegram writes it, or nothing. Written with an explicit `undefined` so a
 * Discord entry, which has no gate and carries the field as absent, fits too.
 */
export interface DecisionGateChatOverride {
  readonly decision_gate?: DecisionGateChatConfig | undefined;
}

/** The same for proactive replies, which Discord does not have either. */
export interface ProactiveReplyChatOverride {
  readonly proactive_reply?: ProactiveReplyConfig | undefined;
}

/**
 * The prompt texts read from each chat's `instructions_file`, keyed by the
 * entry's own id as the file writes it. The two hosts keep separate maps so a
 * Telegram number and a Discord string never share a key space.
 */
export interface ChatInstructions {
  readonly telegram: ReadonlyMap<number, string>;
  readonly discord: ReadonlyMap<string, string>;
}

/**
 * Combines a validated `FileConfig` with already-read prompt texts.
 *
 * The result shares every nested object it is not asked to replace with
 * `fileConfig`; callers that keep a `FileConfig` and a `RawConfig` of the same
 * configuration (as `LoadedConfig` does) therefore hold aliases, not copies, and
 * must never mutate either side. The reload path builds both layers from a
 * `structuredClone` for exactly that reason.
 */
export function assembleRawConfig(
  fileConfig: FileConfig,
  systemPrompt: string,
  instructions: ChatInstructions,
): RawConfig {
  const telegram = resolveTelegramSection(fileConfig.telegram);
  const chats = telegram.chats.map((chat) => {
    const { instructions_file, ...rest } = chat;
    return { ...rest, instructions: instructions.telegram.get(chat.id) ?? '' };
  });
  const discord = resolveDiscordSection(fileConfig.discord);
  const discordChats = discord.chats.map((chat) => {
    const { instructions_file, ...rest } = chat;
    return { ...rest, instructions: instructions.discord.get(chat.id) ?? '' };
  });
  return {
    ...fileConfig,
    developer: {
      record_model_payloads: fileConfig.developer?.record_model_payloads ?? false,
      record_agent_thinking: fileConfig.developer?.record_agent_thinking ?? false,
      agentation: fileConfig.developer?.agentation ?? false,
    },
    agent: { ...resolveAgentSection(fileConfig.agent), system_prompt: systemPrompt },
    vision: resolveVisionSection(fileConfig.vision),
    admin: { ...fileConfig.admin, enabled: fileConfig.admin.enabled !== false },
    telegram: { ...telegram, chats },
    discord: { ...discord, chats: discordChats },
    deprecated_fields: deprecatedConfigFields(fileConfig).map((field) => field.path),
  };
}

/**
 * The configured entry for one provider alias and model id, or `undefined` when
 * the configuration no longer carries it.
 */
export function configuredModel(
  config: { readonly providers: FileConfig['providers'] },
  providerAlias: string,
  modelId: string,
): ModelFileConfig | undefined {
  return config.providers[providerAlias]?.models.find((candidate) => candidate.id === modelId);
}

/**
 * The tool-schema keyword profile one configured model declares. Every caller
 * that sends tool definitions to a model reads it here, so the reduction is
 * decided by the same entry the model was registered from.
 */
export function configuredToolSchemaKeywords(
  config: { readonly providers: FileConfig['providers'] },
  providerAlias: string,
  modelId: string,
): ToolSchemaKeywords | undefined {
  return configuredModel(config, providerAlias, modelId)?.tool_schema_keywords;
}

// The projection lives in its own module but exports through the same barrel.
export {
  allConfiguredChats,
  type ChatConfigRef,
  chatIdAliases,
  configuredChatPath,
  configuredChats,
  fileChatSection,
  type HostIntakeSettings,
  hostConfigured,
  hostIntakeSettings,
  mapConfiguredChats,
  resolveChatConfig,
  storedChatsForConfig,
} from './projection.ts';
