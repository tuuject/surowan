import type {
  ActiveAgentSettings,
  AgentRuntimeConfig,
  AgentSectionConfig,
  AgentSettings,
  DiscordFileChat,
  DiscordRuntimeConfig,
  DiscordSectionConfig,
  FileChat,
  TelegramRuntimeConfig,
  TelegramSectionConfig,
  VisionModelReference,
  VisionRuntimeConfig,
  VisionSectionConfig,
} from './index.ts';
import type { HostKind } from '../im-host/identity.ts';

/**
 * Turns the optional `agent` and `vision` sections into the runtime shape: every
 * field that has a default is filled, while the model identity triple stays
 * optional so an absent triple still means "no invocations".
 */

export function completeAgentSettings(settings: AgentSettings): ActiveAgentSettings | undefined {
  const { provider, model, thinking_level } = settings;
  if (provider === undefined || model === undefined || thinking_level === undefined) {
    return undefined;
  }
  return { provider, model, thinking_level };
}

/** Resolves Chat overrides, or the global defaults when no Chat is supplied. */
export function resolveAgentSettings(
  config: { readonly agent?: AgentSettings | null },
  chat?: Pick<FileChat | DiscordFileChat, 'provider' | 'model' | 'thinking_level'>,
): AgentSettings {
  const agent = config.agent ?? undefined;
  const provider = chat?.provider ?? agent?.provider;
  const model = chat?.model ?? agent?.model;
  const thinking_level = chat?.thinking_level ?? agent?.thinking_level;
  return {
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(thinking_level === undefined ? {} : { thinking_level }),
  };
}

/**
 * Values a configuration gets when it leaves a field out. `idle_grace_seconds`
 * defaults to 0 — not 60 like the documented example — because it is the only
 * value that stays valid for every `telegram.bucket_max_seconds` an empty
 * `agent` section may sit next to.
 */
export const AGENT_DEFAULTS = {
  daily_budget: { max_tokens: 1_000_000_000 },
  max_concurrency: 4,
  context_stop_ratio: 0.8,
  history_messages: 20,
  send_empty_text_strategy: 'reject',
  send_empty_text_fallback_texts: ['……'],
  context: {
    retained_sends_target: 20,
    retained_sends_max: 30,
    hard_token_ratio: 0.6,
    ref_ttl_hours: 72,
    idle_grace_seconds: 0,
    max_wall_clock_seconds: 1_800,
    agent_cache_size: 32,
  },
  rate_limits: {
    sends_per_window: 100,
    window_seconds: 300,
    turns_per_injection: 24,
  },
} as const;

/** Fills the optional `agent` section with `AGENT_DEFAULTS`, field by field. */
export function resolveAgentSection(section: AgentSectionConfig | null | undefined): AgentRuntimeConfig {
  const context = section?.context;
  const rateLimits = section?.rate_limits;
  // Deprecated file-level keys stay out of the runtime shape: inert by
  // construction, never copied through.
  const {
    memory_ttl_warning_days: _deprecatedTtlWarningDays,
    send_empty_text_fallback_enabled: _deprecatedFallbackFlag,
    ...fileFields
  } = section ?? {};
  return {
    ...fileFields,
    daily_budget: { max_tokens: section?.daily_budget?.max_tokens ?? AGENT_DEFAULTS.daily_budget.max_tokens },
    max_concurrency: section?.max_concurrency ?? AGENT_DEFAULTS.max_concurrency,
    context_stop_ratio: section?.context_stop_ratio ?? AGENT_DEFAULTS.context_stop_ratio,
    history_messages: section?.history_messages ?? AGENT_DEFAULTS.history_messages,
    send_empty_text_strategy: section?.send_empty_text_strategy ?? AGENT_DEFAULTS.send_empty_text_strategy,
    send_empty_text_fallback_texts:
      section?.send_empty_text_fallback_texts ?? AGENT_DEFAULTS.send_empty_text_fallback_texts,
    context: {
      retained_sends_target: context?.retained_sends_target ?? AGENT_DEFAULTS.context.retained_sends_target,
      retained_sends_max: context?.retained_sends_max ?? AGENT_DEFAULTS.context.retained_sends_max,
      hard_token_ratio: context?.hard_token_ratio ?? AGENT_DEFAULTS.context.hard_token_ratio,
      ref_ttl_hours: context?.ref_ttl_hours ?? AGENT_DEFAULTS.context.ref_ttl_hours,
      idle_grace_seconds: context?.idle_grace_seconds ?? AGENT_DEFAULTS.context.idle_grace_seconds,
      max_wall_clock_seconds: context?.max_wall_clock_seconds ?? AGENT_DEFAULTS.context.max_wall_clock_seconds,
      agent_cache_size: context?.agent_cache_size ?? AGENT_DEFAULTS.context.agent_cache_size,
    },
    rate_limits: {
      sends_per_window: rateLimits?.sends_per_window ?? AGENT_DEFAULTS.rate_limits.sends_per_window,
      window_seconds: rateLimits?.window_seconds ?? AGENT_DEFAULTS.rate_limits.window_seconds,
      turns_per_injection: rateLimits?.turns_per_injection ?? AGENT_DEFAULTS.rate_limits.turns_per_injection,
    },
  };
}

/**
 * Values a configuration gets when it has no `telegram` section at all. The
 * section's presence is not a feature switch — an empty Chat allowlist already
 * means "no Chat is processed" — so these are ordinary defaults, chosen to
 * match the documented example configuration.
 */
export const TELEGRAM_DEFAULTS = {
  process_bot_messages: false,
  bucket_window_seconds: 15,
} as const;

/** Fills the optional `telegram` section, keeping an absent token absent. */
export function resolveTelegramSection(
  section: TelegramSectionConfig | null | undefined,
): Omit<TelegramRuntimeConfig, 'chats'> & { chats: TelegramSectionConfig['chats'] } {
  return {
    ...(section ?? {}),
    process_bot_messages: section?.process_bot_messages ?? TELEGRAM_DEFAULTS.process_bot_messages,
    bucket_window_seconds: section?.bucket_window_seconds ?? TELEGRAM_DEFAULTS.bucket_window_seconds,
    chats: section?.chats ?? [],
  };
}

/**
 * Values a configuration gets when it has no `discord` section at all. Like
 * Telegram's, the section's presence is not a feature switch: the token and the
 * channel allowlist decide whether anything runs.
 */
export const DISCORD_DEFAULTS = {
  process_bot_messages: false,
  bucket_window_seconds: 15,
} as const;

/** Fills the optional `discord` section, keeping an absent token absent. */
export function resolveDiscordSection(
  section: DiscordSectionConfig | null | undefined,
): Omit<DiscordRuntimeConfig, 'chats'> & { chats: DiscordSectionConfig['chats'] } {
  return {
    ...(section ?? {}),
    process_bot_messages: section?.process_bot_messages ?? DISCORD_DEFAULTS.process_bot_messages,
    bucket_window_seconds: section?.bucket_window_seconds ?? DISCORD_DEFAULTS.bucket_window_seconds,
    chats: section?.chats ?? [],
  };
}

/**
 * The adaptive batch timing's optional fields as resolved when omitted.
 * `bucket_max_seconds` is not here on purpose: it follows the configured window
 * rather than a constant, so a configuration written before the adaptive fields
 * existed keeps its fixed window whatever length it chose.
 */
export const BUCKET_TIMING_DEFAULTS = {
  /** Each triggering message pushes the deadline to at least its arrival plus this. */
  bucket_bump_seconds: 0,
} as const;

/** How long a host's batches collect, in seconds. */
export interface BucketTiming {
  /**
   * The shortest collection: a batch settles no earlier than one window after
   * its anchor, and a round's end restarts this window for a batch still open.
   */
  readonly windowSeconds: number;
  /** Ceiling for message-driven extension, counted from the batch's first message. */
  readonly maxSeconds: number;
  /** Each triggering message pushes the deadline to at least its arrival plus this. */
  readonly bumpSeconds: number;
}

/**
 * The batch timing a host collects with.
 *
 * Telegram and Discord keep their own configured timing, each read from its own
 * section. `bucket_max_seconds` defaults to the window rather than to a
 * constant, so a configuration written before the adaptive fields existed keeps
 * its fixed window whatever length it chose. A room is sealed when its input is
 * released, so it collects nothing. There is no default case: a new host kind
 * does not compile until it names its timing, because config validation checks
 * `agent.context.idle_grace_seconds` against every host's.
 */
export function resolveBucketTiming(
  config: {
    readonly telegram: Pick<
      TelegramRuntimeConfig,
      'bucket_window_seconds' | 'bucket_max_seconds' | 'bucket_bump_seconds'
    >;
    readonly discord: Pick<
      DiscordRuntimeConfig,
      'bucket_window_seconds' | 'bucket_max_seconds' | 'bucket_bump_seconds'
    >;
  },
  hostKind: HostKind,
): BucketTiming {
  switch (hostKind) {
    case 'telegram': {
      const windowSeconds = config.telegram.bucket_window_seconds;
      return {
        windowSeconds,
        maxSeconds: config.telegram.bucket_max_seconds ?? windowSeconds,
        bumpSeconds: config.telegram.bucket_bump_seconds ?? BUCKET_TIMING_DEFAULTS.bucket_bump_seconds,
      };
    }
    case 'discord': {
      const windowSeconds = config.discord.bucket_window_seconds;
      return {
        windowSeconds,
        maxSeconds: config.discord.bucket_max_seconds ?? windowSeconds,
        bumpSeconds: config.discord.bucket_bump_seconds ?? BUCKET_TIMING_DEFAULTS.bucket_bump_seconds,
      };
    }
    case 'playground':
      return { windowSeconds: 0, maxSeconds: 0, bumpSeconds: 0 };
  }
}

/** Values a configuration gets when it leaves a `vision` field out. */
export const VISION_DEFAULTS = {
  max_output_tokens: 2_048,
  max_concurrency: 2,
  prompt_version: 1,
  daily_budget: { max_tokens: 200_000, max_images: 200 },
} as const;

/** Fills the optional `vision` section with `VISION_DEFAULTS`, field by field. */
export function resolveVisionSection(section: VisionSectionConfig | null | undefined): VisionRuntimeConfig {
  return {
    ...(section?.provider === undefined ? {} : { provider: section.provider }),
    ...(section?.model === undefined ? {} : { model: section.model }),
    ...(section?.thinking_level === undefined ? {} : { thinking_level: section.thinking_level }),
    max_output_tokens: section?.max_output_tokens ?? VISION_DEFAULTS.max_output_tokens,
    max_concurrency: section?.max_concurrency ?? VISION_DEFAULTS.max_concurrency,
    prompt_version: section?.prompt_version ?? VISION_DEFAULTS.prompt_version,
    daily_budget: {
      max_tokens: section?.daily_budget?.max_tokens ?? VISION_DEFAULTS.daily_budget.max_tokens,
      max_images: section?.daily_budget?.max_images ?? VISION_DEFAULTS.daily_budget.max_images,
    },
  };
}

/** The configured vision model pair, or undefined when either half is missing. */
export function activeVisionModel(
  vision: Pick<VisionSectionConfig, 'provider' | 'model'> | null | undefined,
): VisionModelReference | undefined {
  const provider = vision?.provider;
  const model = vision?.model;
  return provider === undefined || model === undefined ? undefined : { provider, model };
}
