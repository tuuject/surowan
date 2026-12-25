import Type, { type Static, type TSchema } from 'typebox';
import Compile from 'typebox/compile';
import type { FileConfig, ModelFileConfig, ProviderApi, ThinkingLevelConfig } from '../../../platform/config/index.ts';
import { ModelConfigSchema, ThinkingLevelSchema } from '../../../platform/config/schema-model.ts';
import { PROVIDER_ALIAS_PATTERN } from '../../../platform/config/semantics.ts';
import type { ConfigEdit, SecretWrite } from '../../../platform/config/write.ts';
import type { ModelMetadataDraft } from '../../../platform/models/metadata.ts';
import type { RuntimeConfiguration } from '../../../platform/runtime-config.ts';
import type { SecretStore } from '../../../platform/secrets.ts';
import { AdminQueryError } from '../../../store/admin-query/common.ts';
import type { CallerClass, KeychainUsageForInput, SecretSourceView } from '../../../admin-api/secret-input.ts';

/** Panel bodies carry whole model lists, so they are larger than audit filters. */
export const PROVIDER_BODY_MAX_BYTES = 512 * 1024;
const MAX_MODELS_PER_REQUEST = 200;
const MAX_LOOKUP_IDS = 100;
const Strict = { additionalProperties: false } as const;

const ApiSchema = Type.Union([
  Type.Literal('openai-responses'),
  Type.Literal('openai-completions'),
  Type.Literal('anthropic-messages'),
  Type.Literal('google-generative-ai'),
]);
const PlainSecretSchema = Type.String({ minLength: 1, maxLength: 8_192 });
const EntryNameSchema = Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' });
const SecretInputSchema = Type.Union([
  PlainSecretSchema,
  Type.Object({ value: PlainSecretSchema, name: Type.Optional(EntryNameSchema) }, { additionalProperties: false }),
  Type.Object({ entry: EntryNameSchema }, { additionalProperties: false }),
]);
const HeaderValuesSchema = Type.Record(Type.String({ minLength: 1 }), SecretInputSchema);

const CreateProviderBodySchema = Type.Object(
  {
    alias: Type.String({ pattern: PROVIDER_ALIAS_PATTERN.source }),
    kind: Type.Union([Type.Literal('builtin'), Type.Literal('custom')]),
    provider: Type.Optional(Type.String({ minLength: 1 })),
    base_url: Type.Optional(Type.String({ minLength: 1 })),
    api: Type.Optional(ApiSchema),
    api_key: SecretInputSchema,
    headers: Type.Optional(HeaderValuesSchema),
    models: Type.Array(ModelConfigSchema, { minItems: 1, maxItems: MAX_MODELS_PER_REQUEST }),
  },
  Strict,
);

const UpdateProviderBodySchema = Type.Object(
  {
    base_url: Type.Optional(Type.String({ minLength: 1 })),
    api: Type.Optional(ApiSchema),
    api_key: Type.Optional(SecretInputSchema),
    /** `null` deletes a header; a missing name keeps the stored value. */
    headers: Type.Optional(Type.Record(Type.String({ minLength: 1 }), Type.Union([SecretInputSchema, Type.Null()]))),
  },
  Strict,
);

const ModelsBodySchema = Type.Object(
  { models: Type.Array(ModelConfigSchema, { minItems: 1, maxItems: MAX_MODELS_PER_REQUEST }) },
  Strict,
);

const DeleteModelsBodySchema = Type.Object(
  {
    models: Type.Array(
      Type.Object(
        {
          provider: Type.String({ pattern: PROVIDER_ALIAS_PATTERN.source }),
          model: Type.String({ minLength: 1 }),
        },
        Strict,
      ),
      { minItems: 1, maxItems: MAX_MODELS_PER_REQUEST },
    ),
  },
  Strict,
);
export type DeleteModelsBody = Static<typeof DeleteModelsBodySchema>;

const DiscoverBodySchema = Type.Object(
  {
    alias: Type.Optional(Type.String({ minLength: 1 })),
    kind: Type.Optional(Type.Union([Type.Literal('builtin'), Type.Literal('custom')])),
    provider: Type.Optional(Type.String({ minLength: 1 })),
    base_url: Type.Optional(Type.String({ minLength: 1 })),
    api: Type.Optional(ApiSchema),
    // A temporary discovery connection is tested with the submitted plaintext
    // itself: there is nothing to reuse and an entry reference here would let
    // a caller probe a stored secret against an arbitrary address.
    api_key: Type.Optional(PlainSecretSchema),
    headers: Type.Optional(Type.Record(Type.String({ minLength: 1 }), PlainSecretSchema)),
  },
  Strict,
);

const LookupMetadataBodySchema = Type.Object(
  {
    kind: Type.Union([Type.Literal('builtin'), Type.Literal('custom')]),
    provider: Type.Optional(Type.String({ minLength: 1 })),
    base_url: Type.Optional(Type.String({ minLength: 1 })),
    api: Type.Optional(ApiSchema),
    ids: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: MAX_LOOKUP_IDS }),
  },
  Strict,
);

const VisionBodySchema = Type.Object(
  {
    provider: Type.String({ minLength: 1 }),
    model: Type.String({ minLength: 1 }),
    thinking_level: Type.Optional(ThinkingLevelSchema),
  },
  Strict,
);
const ThinkingLevelBodySchema = Type.Object({ thinking_level: ThinkingLevelSchema }, Strict);

export type CreateProviderBody = Static<typeof CreateProviderBodySchema>;
export type UpdateProviderBody = Static<typeof UpdateProviderBodySchema>;
export type DiscoverBody = Static<typeof DiscoverBodySchema>;
export type LookupMetadataBody = Static<typeof LookupMetadataBodySchema>;

export interface ProviderView {
  readonly alias: string;
  readonly kind: 'builtin' | 'custom';
  readonly provider?: string;
  readonly api: ProviderApi;
  readonly base_url: string;
  readonly header_names: readonly string[];
  readonly models: readonly ModelFileConfig[];
  /** Panel sessions only: where the API key comes from. */
  readonly api_key_source?: SecretSourceView;
  /** Panel sessions only: where each custom header comes from, by header name. */
  readonly header_sources?: Readonly<Record<string, SecretSourceView>>;
}

export interface ProvidersView {
  readonly revision: string;
  /** Whether the deployment declares an external supervisor that restarts `serve`. */
  readonly supervised: boolean;
  /** Null fields mean the identity triple is not (fully) configured: no invocation can start. */
  readonly agent: {
    readonly provider: string | null;
    readonly model: string | null;
    readonly thinking_level: ThinkingLevelConfig | null;
  };
  /**
   * Null fields mean no vision model is configured: read_image and sticker
   * indexing are unavailable. `thinking_level` is the effort analyses run at:
   * the configured one, or the default derived from the model (`low` where
   * offered, `off` for a model that does not reason).
   */
  readonly vision: {
    readonly provider: string | null;
    readonly model: string | null;
    readonly thinking_level: ThinkingLevelConfig | null;
  };
  /**
   * The system-wide auxiliary model. `inherited` means no dedicated config
   * exists and the three fields describe the global agent settings it follows;
   * they are null when the global agent itself is unconfigured.
   */
  readonly tool_model: {
    readonly provider: string | null;
    readonly model: string | null;
    readonly thinking_level: ThinkingLevelConfig | null;
    readonly inherited: boolean;
  };
  readonly restart_required: readonly string[];
  readonly providers: readonly ProviderView[];
}

export interface ProviderPresetView {
  readonly id: string;
  readonly name: string;
  readonly api: ProviderApi;
  readonly base_url: string;
}

export interface ModelDiscoveryItem extends ModelMetadataDraft {
  /** The model id is already configured on this provider. */
  readonly configured: boolean;
}

export interface DiscoverResponse {
  readonly endpoint: string;
  readonly models: readonly ModelDiscoveryItem[];
  /**
   * Set when the models.dev catalog could not be fetched. The listing itself is
   * still returned: metadata is enrichment, and the admin can fill it in by hand
   * rather than being blocked by a source that is only one of several.
   */
  readonly metadata_source_error: string | null;
}

export interface LookupMetadataResponse {
  readonly models: readonly ModelMetadataDraft[];
  readonly metadata_source_error: string | null;
}

export interface ProviderWriteContext {
  /** The configuration file as it is on disk right now. */
  readonly file: FileConfig;
  readonly secrets: SecretStore;
  /**
   * The configuration the running process serves. Saved-mode discovery compares
   * the file against it, because a connection the process has not applied may
   * not receive the credentials the process resolved.
   */
  readonly snapshot: RuntimeConfiguration;
  /** Keychain entries and raw-file usage, for naming and reuse decisions. */
  readonly keychain: KeychainUsageForInput;
  /** Panel session or programmatic credential; programmatic cannot reuse entries. */
  readonly caller: CallerClass;
}

/** What one provider write does: file edits plus in-place value rotations. */
export interface ProviderWritePlan {
  readonly edits: readonly ConfigEdit[];
  /** Keychain changes that ride outside the edits: repairs and in-place rotations. */
  readonly secrets: SecretWrite;
}

const createProviderValidator = Compile(CreateProviderBodySchema);
const updateProviderValidator = Compile(UpdateProviderBodySchema);
const modelsBodyValidator = Compile(ModelsBodySchema);
const modelValidator = Compile(ModelConfigSchema);
const discoverValidator = Compile(DiscoverBodySchema);
const lookupValidator = Compile(LookupMetadataBodySchema);
const deleteModelsValidator = Compile(DeleteModelsBodySchema);
const visionValidator = Compile(VisionBodySchema);
const thinkingLevelValidator = Compile(ThinkingLevelBodySchema);

export function parseAlias(segment: string): string {
  if (!PROVIDER_ALIAS_PATTERN.test(segment)) {
    throw new AdminQueryError('invalid_alias', 'alias must match the provider alias pattern');
  }
  return segment;
}

export function parseCreateProviderBody(value: unknown): CreateProviderBody {
  return parseWith(createProviderValidator, value);
}

export function parseUpdateProviderBody(value: unknown): UpdateProviderBody {
  return parseWith(updateProviderValidator, value);
}

export function parseModelsBody(value: unknown): readonly ModelFileConfig[] {
  return parseWith(modelsBodyValidator, value).models;
}

export function parseModelBody(value: unknown): ModelFileConfig {
  return parseWith(modelValidator, value);
}

export function parseDeleteModelsBody(value: unknown): DeleteModelsBody {
  return parseWith(deleteModelsValidator, value);
}

export function parseDiscoverBody(value: unknown): DiscoverBody {
  return parseWith(discoverValidator, value);
}

export function parseLookupMetadataBody(value: unknown): LookupMetadataBody {
  return parseWith(lookupValidator, value);
}

export type VisionBody = Static<typeof VisionBodySchema>;

export function parseVisionBody(value: unknown): VisionBody {
  return parseWith(visionValidator, value);
}

export function parseThinkingLevelBody(value: unknown): { readonly thinking_level: ThinkingLevelConfig } {
  return parseWith(thinkingLevelValidator, value);
}

type Validator<T extends TSchema> = import('typebox/compile').Validator<import('typebox').TProperties, T>;

function parseWith<T extends TSchema>(validator: Validator<T>, value: unknown): Static<T> {
  if (typeof value !== 'object' || value === null) {
    throw new AdminQueryError('invalid_body', 'Request body must be a JSON object');
  }
  if (!validator.Check(value)) {
    const detail = validator
      .Errors(value)
      .slice(0, 5)
      .map((error) => `${error.instancePath || '/'}: ${error.message}`)
      .join('; ');
    throw new AdminQueryError('invalid_body', detail);
  }
  return value as Static<T>;
}
