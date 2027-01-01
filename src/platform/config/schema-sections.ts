import Type, { type TLiteral } from 'typebox';
import { CHAT_LANGUAGES, type ChatLanguage } from '../chat-language.ts';
import {
  MCP_SERVER_ALIAS_PATTERN,
  PositiveInteger,
  SecretRefSchema,
  Strict,
  ThinkingLevelSchema,
  ToolPolicySchema,
} from './schema-model.ts';

/**
 * The participation, chat, agent, vision, tool-model and dictionary sections of
 * the configuration file; `resolve.ts` turns the runtime-relevant ones
 * into their filled form.
 */

// Local wall-clock times, resolved against the chat's timezone. `24:00` is the
// end of the day, so `00:00-24:00` covers a full day.
export const ParticipationWindowSchema = Type.Object(
  {
    start: Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }),
    end: Type.String({ pattern: '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' }),
    days: Type.Optional(Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { minItems: 1, uniqueItems: true })),
  },
  Strict,
);

// `active_windows` and `trigger_keywords` are admin-authored lists whose length
// carries no behavioral meaning, so they stay unbounded like every other list in
// this file. An empty `active_windows` list is meaningful: it keeps the schedule
// gate on with no scheduled periods, so ordinary messages only open a batch
// while an attention window from a direct trigger (@, replies, bot commands or
// keywords) is still open. `trigger_keywords` does not enable the gate; keywords
// match as direct triggers in every non-explicit mode, and an empty list simply
// adds no keyword.
const ParticipationSharedFields = {
  active_windows: Type.Optional(Type.Array(ParticipationWindowSchema)),
  trigger_keywords: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { uniqueItems: true })),
  attention_window_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 86_400 })),
};

/** Telegram's participation: `ask_only` limits the Chat to `/ask`; `at_only` is not a Telegram field. */
export const ParticipationSchema = Type.Object(
  {
    ask_only: Type.Optional(Type.Boolean()),
    ...ParticipationSharedFields,
  },
  Strict,
);

/**
 * Discord's participation: the schedule, keyword and attention fields are the
 * same, but there is no `/ask` here, so the explicit trigger is an @mention of
 * the bot and the switch is `at_only`. `ask_only` is not a Discord field.
 */
export const DiscordParticipationSchema = Type.Object(
  {
    at_only: Type.Optional(Type.Boolean()),
    ...ParticipationSharedFields,
  },
  Strict,
);

// Probabilistic scheduling for *proactive* group participation. Direct
// invocations (mention, reply to the bot, trigger keyword, bot command) never
// pass through it. Every field is optional so a Chat can inherit the global
// value field by field.
export const ProactiveReplySchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    base_probability: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    increment: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    // The attempt that is guaranteed to hit, counted from 1.
    hard_pity: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  Strict,
);

/**
 * The Decisions entry gate: before a batch reaches the main model, a small
 * decision model is asked one yes/no question, and a rejected batch is closed
 * without starting an invocation. The six behavior fields live on both levels
 * and inherit field by field; the connection fields below them are global only,
 * because one credential and endpoint serve every Chat.
 */
const DecisionGateBehaviorFields = {
  enabled: Type.Optional(
    Type.Boolean({
      description: 'Ask the decision model before the batch reaches the main model; off by default.',
    }),
  ),
  mode: Type.Optional(
    Type.Union([Type.Literal('shadow'), Type.Literal('enforce')], {
      description:
        'shadow records the decision without changing scheduling; enforce withholds a rejected batch from the main model.',
    }),
  ),
  threshold: Type.Optional(
    Type.Number({
      minimum: 0,
      maximum: 1,
      description:
        'The probability at or above which the batch is handed to the main model. Tied to model and instructions: changing either invalidates the default, which is 0.57.',
    }),
  ),
  history_messages: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: 50,
      description: 'How many earlier visible messages of the Conversation are sent as history; 0 sends none.',
    }),
  ),
  pending_messages: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 50,
      description: 'How many of the newest messages in the batch are sent as pending.',
    }),
  ),
  instructions: Type.Optional(
    Type.String({
      minLength: 1,
      description:
        'The question asked about the batch, replacing the default text. It must stay a yes/no question whose "yes" answer means the batch should be handed to the main model. Changing it invalidates the default threshold, so observe the gate in shadow mode again first. Supports {{ bot.name }} and {{ bot.username }}.',
    }),
  ),
};

export const DecisionGateChatSchema = Type.Object(DecisionGateBehaviorFields, Strict);

export const DecisionGateSchema = Type.Object(
  {
    ...DecisionGateBehaviorFields,
    model: Type.Optional(
      Type.String({
        minLength: 1,
        description: 'The decision model id sent in the request; the default is typesafe/jev-1.14.',
      }),
    ),
    base_url: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 2048,
        description:
          'The HTTPS API prefix the client appends /decisions to; https://openrouter.ai/api/alpha by default. Credentials, query and fragment are rejected.',
      }),
    ),
    api_key: Type.Optional(SecretRefSchema),
    timeout_ms: Type.Optional(
      Type.Integer({
        minimum: 500,
        maximum: 10_000,
        description:
          'The budget shared by credential resolution and the HTTP request; 3000 by default. A decision that exceeds it admits the batch.',
      }),
    ),
  },
  Strict,
);

export const DictionaryInjectionModeSchema = Type.Union([
  Type.Literal('off'),
  Type.Literal('on_demand'),
  Type.Literal('aggressive'),
]);

/**
 * The file shape of the `agent` section: every field optional, because a
 * deployment may run without a model at all (message ingestion and the panel
 * still work; no invocation ever starts). The runtime-facing form is
 * `AgentRuntimeConfig`, produced by `resolveAgentSection`.
 */
export const AgentContextSectionSchema = Type.Object(
  {
    retained_sends_target: Type.Optional(Type.Integer({ minimum: 1 })),
    retained_sends_max: Type.Optional(Type.Integer({ minimum: 2 })),
    hard_token_ratio: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 0.8 })),
    ref_ttl_hours: Type.Optional(Type.Integer({ minimum: 1 })),
    idle_grace_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 3_600 })),
    max_wall_clock_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 86_400 })),
    agent_cache_size: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  Strict,
);
export const AgentRateLimitsSectionSchema = Type.Object(
  {
    sends_per_window: Type.Optional(Type.Integer({ minimum: 1 })),
    window_seconds: Type.Optional(Type.Integer({ minimum: 1 })),
    turns_per_injection: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  Strict,
);
/** What a text send without `text` becomes: an error, a silent no-op, or a configured fallback text. */
export const EmptyTextSendStrategySchema = Type.Union([
  Type.Literal('reject'),
  Type.Literal('silent_success'),
  Type.Literal('random_text'),
]);

export const AgentSectionSchema = Type.Object(
  {
    provider: Type.Optional(Type.String({ minLength: 1 })),
    model: Type.Optional(Type.String({ minLength: 1 })),
    daily_budget: Type.Optional(Type.Object({ max_tokens: Type.Optional(PositiveInteger) }, Strict)),
    thinking_level: Type.Optional(ThinkingLevelSchema),
    system_prompt_file: Type.Optional(Type.String({ minLength: 1 })),
    send_max_text_length: Type.Optional(Type.Integer({ minimum: 1, maximum: 4096 })),
    send_disallow_blank_lines: Type.Optional(Type.Boolean()),
    max_concurrency: Type.Optional(PositiveInteger),
    context_stop_ratio: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 0.8 })),
    history_messages: Type.Optional(Type.Integer({ minimum: 1 })),
    memory_ttl_warning_days: Type.Optional(
      Type.Integer({
        minimum: 1,
        deprecated: true,
        description: 'Deprecated: still accepted but has no effect; remove the field.',
      }),
    ),
    send_nudge_enabled: Type.Optional(Type.Boolean()),
    send_barrier_enabled: Type.Optional(Type.Boolean()),
    end_invocation_enabled: Type.Optional(Type.Boolean()),
    allow_reply_message_multiple_times: Type.Optional(Type.Boolean({ default: false })),
    send_duplicate_guard_enabled: Type.Optional(Type.Boolean({ default: true })),
    send_empty_text_strategy: Type.Optional(EmptyTextSendStrategySchema),
    send_empty_text_fallback_enabled: Type.Optional(
      Type.Boolean({
        default: false,
        deprecated: true,
        description:
          'Deprecated: has no effect; set send_empty_text_strategy to "random_text" for the old fallback behaviour.',
      }),
    ),
    // One line each: the panel edits the list as a one-per-line textarea, so a
    // line break inside an entry could not survive a round trip there.
    send_empty_text_fallback_texts: Type.Optional(
      Type.Array(Type.String({ maxLength: 4096, pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$' }), { minItems: 1 }),
    ),
    context: Type.Optional(AgentContextSectionSchema),
    rate_limits: Type.Optional(AgentRateLimitsSectionSchema),
  },
  Strict,
);

/**
 * The file shape of the `vision` section: every field optional, because a
 * deployment may run without a vision model. Without the provider/model pair,
 * `read_image` and background sticker indexing are unavailable, while a
 * multimodal agent still receives newly injected images directly. The
 * runtime-facing form is `VisionRuntimeConfig`, produced by
 * `resolveVisionSection`.
 */
export const VisionSectionSchema = Type.Object(
  {
    provider: Type.Optional(Type.String({ minLength: 1 })),
    model: Type.Optional(Type.String({ minLength: 1 })),
    /**
     * The effort a reasoning vision model analyzes with. Absent means `low`, or
     * the weakest effort above `off` for a model without `low`; a model that
     * does not reason is sent none.
     */
    thinking_level: Type.Optional(ThinkingLevelSchema),
    max_output_tokens: Type.Optional(PositiveInteger),
    max_concurrency: Type.Optional(PositiveInteger),
    background_sticker_concurrency: Type.Optional(
      Type.Literal(1, {
        deprecated: true,
        description: 'Deprecated: still accepted but has no effect; remove the field.',
      }),
    ),
    prompt_version: Type.Optional(PositiveInteger),
    daily_budget: Type.Optional(
      Type.Object({ max_tokens: Type.Optional(PositiveInteger), max_images: Type.Optional(PositiveInteger) }, Strict),
    ),
  },
  Strict,
);

/**
 * The system-wide auxiliary model for dictionary merge and future helper tasks.
 * Absent means "inherit the global agent settings"; each Chat override is
 * deliberately not consulted, so one group's chat model cannot change a
 * system-wide helper call.
 */
export const ToolModelSchema = Type.Object(
  {
    provider: Type.String({ minLength: 1 }),
    model: Type.String({ minLength: 1 }),
    thinking_level: ThinkingLevelSchema,
  },
  Strict,
);

export const DictionarySectionSchema = Type.Object(
  { injection_mode: Type.Optional(DictionaryInjectionModeSchema) },
  Strict,
);

/**
 * One configured search engine. The provider id stays a plain string here: the
 * set of registered providers comes from plugins, so the web-search plugin
 * checks membership while the schema only checks the shape.
 */
export const SearchEngineSchema = Type.Object(
  {
    id: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }),
    provider: Type.String({ pattern: '^[a-z][a-z0-9-]{0,63}$' }),
    enabled: Type.Optional(Type.Boolean()),
    endpoint: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    api_key: Type.Optional(SecretRefSchema),
    results: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
    timeout_seconds: Type.Optional(Type.Integer({ minimum: 5, maximum: 30 })),
    note: Type.Optional(Type.String({ maxLength: 1000 })),
  },
  Strict,
);

/**
 * The `web_search` section. The whole section is optional and its absence means
 * "disabled"; inside a present section only the switch is required to turn the
 * feature off, so `engines` may stay empty.
 */
export const WebSearchSectionSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    engines: Type.Optional(Type.Array(SearchEngineSchema, { maxItems: 32 })),
    url_filters: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 512 }), { maxItems: 50 })),
  },
  Strict,
);

/**
 * Optional group-chat memory. When enabled, the runtime consolidates a quiet
 * Chat's unprocessed messages into dated event memories; each memory keeps the
 * inclusive Telegram message-id range it was written from. `idle_minutes` is how
 * long the Chat must stay quiet before a still-running local day is consolidated
 * (a finished local day is consolidated without waiting). `thirty_hour_clock`
 * only changes what a dated recall search covers: off (the default) is the
 * calendar day; `non_overlapping` is 06:00 to 06:00 of the next date;
 * `overlapping` is midnight to 06:00 of the next date.
 */
export const GroupMemorySchema = Type.Object(
  {
    enabled: Type.Boolean(),
    idle_minutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_440 })),
    thirty_hour_clock: Type.Optional(
      Type.Union([Type.Literal('off'), Type.Literal('non_overlapping'), Type.Literal('overlapping')]),
    ),
  },
  Strict,
);

/**
 * One per-Chat MCP binding: which of a configured server's tools this Chat may
 * call, and the policy those tools get here. Connection settings stay on the
 * server, so a Chat that needs a different command, URL or credential refers to
 * another alias instead of overriding one.
 */
export const ChatMcpBindingSchema = Type.Object(
  {
    server: Type.String({ pattern: MCP_SERVER_ALIAS_PATTERN }),
    tools: Type.Optional(
      Type.Union([Type.Literal('*'), Type.Array(Type.String({ minLength: 1 }), { uniqueItems: true })]),
    ),
    tool_policies: Type.Optional(Type.Array(ToolPolicySchema)),
  },
  Strict,
);

/**
 * A Discord ID is a Snowflake: a decimal string, because a JSONC number
 * literal would lose precision above 2^53 before the schema ever saw it. The
 * length bounds fit every Snowflake issued since 2015; the cap at the signed
 * 64-bit maximum the store can hold is a semantic rule in `semantics.ts`.
 */
export const DISCORD_ID_PATTERN = '^[1-9][0-9]{16,19}$';
export const DiscordIdSchema = Type.String({ pattern: DISCORD_ID_PATTERN });

function chatLanguageLiterals(): [TLiteral<ChatLanguage>, ...TLiteral<ChatLanguage>[]] {
  const [first] = CHAT_LANGUAGES;
  return [Type.Literal(first), ...CHAT_LANGUAGES.slice(1).map((language) => Type.Literal(language))];
}

/** The Chat's language for bot command replies, manual selection and product knowledge. */
export const ChatLanguageSchema = Type.Union(chatLanguageLiterals());

/**
 * Opens `/pause` to every identifiable member of the Chat; absent and `false`
 * both keep it with the host's `admins`. `/resume` has no such field on
 * purpose: a member can silence the bot, only an administrator lets it speak
 * again.
 */
const PauseByMembersSchema = Type.Optional(
  Type.Boolean({ description: 'Let every member of this chat run /pause; /resume stays with the bot administrators.' }),
);

/**
 * One configured Discord channel. The Telegram-only fields (`topic_ids`,
 * `proactive_reply`, `decision_gate`) do not exist here: Discord has no
 * threads, and neither proactive replies nor the entry gate run on Discord.
 */
export const DiscordChatSchema = Type.Object(
  {
    id: DiscordIdSchema,
    language: Type.Optional(ChatLanguageSchema),
    pause_by_members: PauseByMembersSchema,
    ignored_user_ids: Type.Optional(Type.Array(DiscordIdSchema, { uniqueItems: true })),
    timezone: Type.Optional(Type.String({ minLength: 1 })),
    instructions_file: Type.Optional(Type.String({ minLength: 1 })),
    group_memory: Type.Optional(GroupMemorySchema),
    participation: Type.Optional(DiscordParticipationSchema),
    dictionary_injection_mode: Type.Optional(DictionaryInjectionModeSchema),
    mcp: Type.Optional(Type.Array(ChatMcpBindingSchema)),
    provider: Type.Optional(Type.String({ minLength: 1 })),
    model: Type.Optional(Type.String({ minLength: 1 })),
    thinking_level: Type.Optional(ThinkingLevelSchema),
  },
  Strict,
);

export const ChatSchema = Type.Object(
  {
    id: Type.Integer(),
    language: Type.Optional(ChatLanguageSchema),
    pause_by_members: PauseByMembersSchema,
    topic_ids: Type.Optional(Type.Array(PositiveInteger, { minItems: 1, uniqueItems: true })),
    ignored_user_ids: Type.Optional(Type.Array(PositiveInteger, { uniqueItems: true })),
    timezone: Type.Optional(Type.String({ minLength: 1 })),
    instructions_file: Type.Optional(Type.String({ minLength: 1 })),
    group_memory: Type.Optional(GroupMemorySchema),
    participation: Type.Optional(ParticipationSchema),
    proactive_reply: Type.Optional(ProactiveReplySchema),
    decision_gate: Type.Optional(DecisionGateChatSchema),
    dictionary_injection_mode: Type.Optional(DictionaryInjectionModeSchema),
    mcp: Type.Optional(Type.Array(ChatMcpBindingSchema)),
    provider: Type.Optional(Type.String({ minLength: 1 })),
    model: Type.Optional(Type.String({ minLength: 1 })),
    thinking_level: Type.Optional(ThinkingLevelSchema),
  },
  Strict,
);
