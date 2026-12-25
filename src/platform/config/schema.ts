import Type from 'typebox';
import {
  BuiltinProviderSchema,
  CustomProviderSchema,
  DefaultToolPolicySchema,
  MCP_SERVER_ALIAS_PATTERN,
  McpExposureSchema,
  McpServerDescriptionSchema,
  PositiveInteger,
  SecretRefSchema,
  Strict,
  ToolPolicySchema,
} from './schema-model.ts';
import {
  AgentSectionSchema,
  ChatSchema,
  DecisionGateSchema,
  DictionarySectionSchema,
  DiscordChatSchema,
  DiscordIdSchema,
  DiscordParticipationSchema,
  ParticipationSchema,
  ProactiveReplySchema,
  ToolModelSchema,
  VisionSectionSchema,
  WebSearchSectionSchema,
} from './schema-sections.ts';

/**
 * The remaining file sections — sticker sets, tool policies, MCP servers, admin
 * and image — plus the root `ConfigSchema` that composes every section into the
 * parsed file shape.
 */

// `name` identifies the Telegram set; `alias` is only its nickname, so renaming
// it keeps the synchronized stickers and their index. `note` is operator
// guidance on when to use the set and is shown to the model with the catalog.
export const STICKER_SET_NOTE_MAX_LENGTH = 500;
const StickerSetSchema = Type.Object(
  {
    alias: Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' }),
    name: Type.String({ minLength: 1 }),
    note: Type.Optional(Type.String({ minLength: 1, maxLength: STICKER_SET_NOTE_MAX_LENGTH })),
  },
  Strict,
);

const StdioMcpSchema = Type.Object(
  {
    alias: Type.String({ pattern: MCP_SERVER_ALIAS_PATTERN }),
    transport: Type.Literal('stdio'),
    command: Type.Array(Type.String(), { minItems: 1 }),
    // Deprecated and ignored: startup no longer waits for or fails on MCP.
    // Accepted so old files keep loading; validation warns while it remains.
    required: Type.Optional(Type.Boolean()),
    tools: Type.Union([Type.Literal('*'), Type.Array(Type.String({ minLength: 1 }), { uniqueItems: true })]),
    payload_max_bytes: Type.Integer({ minimum: 1, maximum: 1_048_576 }),
    result_max_bytes: Type.Integer({ minimum: 1, maximum: 32_768 }),
    env: Type.Optional(Type.Record(Type.String({ minLength: 1 }), SecretRefSchema)),
    tool_policies: Type.Optional(Type.Array(ToolPolicySchema)),
    default_tool_policy: Type.Optional(DefaultToolPolicySchema),
    exposure: Type.Optional(McpExposureSchema),
    description: Type.Optional(McpServerDescriptionSchema),
    // Omitted means enabled: whether the model may read the skills this server publishes.
    skills: Type.Optional(Type.Boolean()),
  },
  Strict,
);
const HttpMcpSchema = Type.Object(
  {
    alias: Type.String({ pattern: MCP_SERVER_ALIAS_PATTERN }),
    transport: Type.Literal('streamable_http'),
    url: Type.String({ minLength: 1 }),
    follow_redirects: Type.Literal(false),
    // Deprecated and ignored: startup no longer waits for or fails on MCP.
    // Accepted so old files keep loading; validation warns while it remains.
    required: Type.Optional(Type.Boolean()),
    tools: Type.Union([Type.Literal('*'), Type.Array(Type.String({ minLength: 1 }), { uniqueItems: true })]),
    payload_max_bytes: Type.Integer({ minimum: 1, maximum: 1_048_576 }),
    result_max_bytes: Type.Integer({ minimum: 1, maximum: 32_768 }),
    headers: Type.Optional(Type.Record(Type.String({ minLength: 1 }), SecretRefSchema)),
    tool_policies: Type.Optional(Type.Array(ToolPolicySchema)),
    default_tool_policy: Type.Optional(DefaultToolPolicySchema),
    exposure: Type.Optional(McpExposureSchema),
    description: Type.Optional(McpServerDescriptionSchema),
    // Omitted means enabled: whether the model may read the skills this server publishes.
    skills: Type.Optional(Type.Boolean()),
  },
  Strict,
);

const AdminSchema = Type.Object(
  {
    // The panel is part of every deployment now; only an operator who really
    // means to run headless (with Telegram connected) writes `false`.
    enabled: Type.Optional(Type.Boolean()),
    host: Type.String({ minLength: 1 }),
    port: Type.Integer({ minimum: 1, maximum: 65_535 }),
    session_ttl_hours: Type.Integer({ minimum: 1, maximum: 720 }),
    static_dir: Type.Optional(Type.String({ minLength: 1 })),
    public_url: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
  },
  Strict,
);

/**
 * The image section is soft-validated: `validateFileConfig` strips an invalid section
 * (recording a warning) instead of rejecting the whole configuration, so a
 * broken image block degrades to "image generation disabled" and can never
 * keep the bot from starting. The section's absence is simply "disabled".
 */
export const ImageSectionSchema = Type.Object(
  {
    // Credential name -> SecretRef. Values are resolved per candidate
    // apply (never at diff time), so the core only ever sees strings.
    credentials: Type.Record(Type.String({ pattern: '^[a-zA-Z0-9_-]{1,80}$' }), SecretRefSchema),
    // Structurally validated here; the exact capability/enum contract is
    // enforced by the image-service package when a snapshot is prepared.
    models: Type.Array(
      Type.Object(
        {
          id: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,80}$' }),
          name: Type.String({ minLength: 1, maxLength: 80 }),
          description: Type.Optional(Type.String({ maxLength: 1000 })),
          provider: Type.String({ minLength: 1, maxLength: 40 }),
          upstreamModel: Type.String({ pattern: '^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$' }),
          credentialRef: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,80}$' }),
          providerTag: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,80}(?:\\/[a-zA-Z0-9_-]{1,80})?$' }),
          capabilities: Type.Object(
            {
              imageInput: Type.Boolean(),
              maxInputImages: Type.Integer({ minimum: 0, maximum: 16 }),
              maxOutputs: Type.Integer({ minimum: 1, maximum: 10 }),
              aspectRatios: Type.Array(Type.String(), { minItems: 1 }),
              resolutionClasses: Type.Array(Type.String(), { minItems: 1 }),
              // Optional so sections written before the size intent keep loading;
              // the image-service contract owns the exact vocabulary and rules.
              sizeControl: Type.Optional(
                Type.Union([Type.Literal('none'), Type.Literal('resolution'), Type.Literal('pixels')]),
              ),
              outputSizes: Type.Optional(Type.Array(Type.String(), { minItems: 1 })),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
      { maxItems: 64 },
    ),
  },
  { additionalProperties: false },
);

/**
 * The `discord` section, shaped like `telegram` and equally optional: a
 * deployment that configures no token leaves Discord disabled. It carries only
 * what Discord has — no stickers, no `/ask`-based participation, no proactive
 * replies or entry gate — and every ID in it is a decimal string.
 */
export const DiscordSectionSchema = Type.Object(
  {
    token: Type.Optional(SecretRefSchema),
    process_bot_messages: Type.Boolean(),
    mention_typing_enabled: Type.Optional(Type.Boolean()),
    // Same adaptive batch timing as Telegram, read from this section only.
    bucket_window_seconds: Type.Integer({ minimum: 0, maximum: 300 }),
    bucket_max_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 300 })),
    bucket_bump_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 300 })),
    participation: Type.Optional(DiscordParticipationSchema),
    chats: Type.Array(DiscordChatSchema),
    admins: Type.Optional(Type.Array(DiscordIdSchema, { uniqueItems: true })),
  },
  Strict,
);

export const ConfigSchema = Type.Object(
  {
    version: Type.Literal(1),
    data_dir: Type.String({ minLength: 1 }),
    timezone: Type.String({ minLength: 1 }),
    // `telegram` may be absent entirely: a deployment that only wants the
    // playground configures no IM at all. Inside a present section every field
    // keeps its old default rules — only the token is optional (empty means
    // "disabled") and the Chat allowlist may stay empty until the bot has been
    // added to a group.
    telegram: Type.Optional(
      Type.Object(
        {
          token: Type.Optional(SecretRefSchema),
          process_bot_messages: Type.Boolean(),
          sticker_trigger_enabled: Type.Optional(Type.Boolean()),
          mention_typing_enabled: Type.Optional(Type.Boolean()),
          // The shortest a batch collects. The two optional fields below turn the
          // fixed window into an adaptive one; left out, a batch settles exactly
          // one window after its first message, as before they existed.
          bucket_window_seconds: Type.Integer({ minimum: 0, maximum: 300 }),
          bucket_max_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 300 })),
          bucket_bump_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 300 })),
          participation: Type.Optional(ParticipationSchema),
          proactive_reply: Type.Optional(ProactiveReplySchema),
          decision_gate: Type.Optional(DecisionGateSchema),
          chats: Type.Array(ChatSchema),
          admins: Type.Optional(Type.Array(Type.Integer({ minimum: 1 }), { uniqueItems: true })),
          sticker_sets: Type.Optional(Type.Array(StickerSetSchema)),
        },
        Strict,
      ),
    ),
    // `discord` is optional like `telegram`: absent, or present without a token,
    // means Discord is disabled. The two sections are independent, and a
    // deployment may run either or both.
    discord: Type.Optional(DiscordSectionSchema),
    providers: Type.Record(Type.String({ minLength: 1 }), Type.Union([BuiltinProviderSchema, CustomProviderSchema])),
    // `agent` may be absent, null or a partial object: every field is optional,
    // and only the provider/model/thinking_level triple decides whether any
    // invocation can start — everything else resolves to AGENT_DEFAULTS.
    agent: Type.Optional(Type.Union([AgentSectionSchema, Type.Null()])),
    // `vision` may be absent, null or a partial object, like `agent`: only the
    // provider/model pair decides whether image analysis runs, and everything
    // else resolves to VISION_DEFAULTS.
    vision: Type.Optional(Type.Union([VisionSectionSchema, Type.Null()])),
    image: Type.Optional(ImageSectionSchema),
    dictionary: Type.Optional(DictionarySectionSchema),
    // Absent means disabled. A present section with `enabled: false` is the
    // explicit way to turn the same feature off; both hide the capability and
    // its skill from every invocation.
    web_search: Type.Optional(WebSearchSectionSchema),
    tool_model: Type.Optional(ToolModelSchema),
    retention: Type.Object(
      {
        online_days: PositiveInteger,
        backup_copies: PositiveInteger,
        // Read event warnings are kept this long after they are marked read.
        // Optional so existing configurations keep working; the runtime default
        // is 30 days.
        warning_read_days: Type.Optional(PositiveInteger),
      },
      Strict,
    ),
    paths: Type.Object(
      {
        database: Type.String({ minLength: 1 }),
        media_cache: Type.String({ minLength: 1 }),
        backups: Type.String({ minLength: 1 }),
      },
      Strict,
    ),
    mcp: Type.Optional(Type.Object({ servers: Type.Array(Type.Union([StdioMcpSchema, HttpMcpSchema])) }, Strict)),
    admin: AdminSchema,
    developer: Type.Optional(
      Type.Object(
        {
          record_model_payloads: Type.Optional(Type.Boolean({ default: false })),
          record_agent_thinking: Type.Optional(Type.Boolean({ default: false })),
          // Loads the Agentation annotation toolbar into the panel for signed-in
          // administrators, so a production deployment can be reviewed in place.
          agentation: Type.Optional(Type.Boolean({ default: false })),
        },
        Strict,
      ),
    ),
    // Where the panel reads model metadata (limits, modalities, prices) from
    // when models are added. Absent means https://models.dev/api.json; a mirror
    // must serve the same catalog format. Hot: the next lookup uses it.
    models_dev: Type.Optional(
      Type.Object({ api_url: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })) }, Strict),
    ),
    // Settings of optional built-in modules, keyed by plugin id. The core never
    // reads a value: each plugin validates its own entry, so an entry whose
    // plugin was removed is ignored instead of failing startup.
    plugins: Type.Optional(Type.Record(Type.String({ minLength: 1 }), Type.Object({}, { additionalProperties: true }))),
    web_fetch: Type.Optional(
      Type.Object(
        {
          // Proxy fake-ip modes (Clash, Surge) answer every DNS lookup with a
          // 198.18.0.0/15 address; only such deployments may accept it, since
          // anywhere else a hostname resolving there is an SSRF attempt.
          allow_proxy_synthetic_addresses: Type.Optional(Type.Boolean()),
          // Lets the model reach loopback, LAN and cloud metadata endpoints; only
          // for trusted single-user deployments that fetch their own services.
          dangerously_allow_all_ip_addresses: Type.Optional(Type.Boolean()),
          // Defaults to true: advertise text/markdown so negotiating sites skip HTML extraction.
          accept_markdown: Type.Optional(Type.Boolean()),
        },
        Strict,
      ),
    ),
  },
  Strict,
);
