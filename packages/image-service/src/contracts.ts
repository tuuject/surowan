import { z } from 'zod';

/**
 * Domain contracts for the image generation core. This module must stay safe to
 * import from browsers and adapters: no Node, SQLite or Sharp imports. Product
 * assumptions from the standalone app (auth, API keys, HTTP URLs, config files)
 * are deliberately absent; ownership is an opaque string supplied by the host.
 */

export const idSchema = z.uuid();
export const nameSchema = z.string().trim().min(1).max(160);
const descriptionSchema = z.string().max(2000);
const categorySchema = z.string().trim().max(80);
/**
 * Free-form searchable tags, stored as one editable text line and matched by
 * substring. The bound is exported because the metadata-extraction bounds
 * derive from it: the worst-case joined suggestion must fit this line.
 */
export const KEYWORDS_LINE_MAX = 500;
const keywordsSchema = z.string().max(KEYWORDS_LINE_MAX);
export const MAX_PROMPT_LENGTH = 32_000;
export const AGENT_PROMPT_PREVIEW_LENGTH = 600;
/** How much of the authored prompt a `GenerationSummary` carries. */
export const SUMMARY_PROMPT_PREVIEW_LENGTH = 200;
export const promptBodySchema = z
  .string()
  .min(1)
  .max(MAX_PROMPT_LENGTH)
  .refine((value) => !value.includes('{{') && !value.includes('}}'), 'Prompt 素材不支持递归引用或引用分隔符');
export const promptCreateSchema = z
  .object({
    name: nameSchema,
    body: promptBodySchema,
    description: descriptionSchema.default(''),
    category: categorySchema.default(''),
  })
  .strict();
export const promptUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    body: promptBodySchema.optional(),
    description: descriptionSchema.optional(),
    category: categorySchema.optional(),
    agentVisible: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, '至少修改一个字段');
/**
 * The most one uploaded reference image may weigh. It bounds what a caller can
 * push into the library; it is not a property of the pictures the library holds,
 * so provider outputs are never measured against it.
 */
export const maxUploadImageBytes = 20 * 1024 * 1024;
export const imageCreateSchema = z
  .object({
    name: nameSchema,
    base64: z
      .string()
      .min(4)
      .max(Math.ceil(maxUploadImageBytes / 3) * 4),
    mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    description: descriptionSchema.default(''),
    category: categorySchema.default(''),
  })
  .strict();
export const imageUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    description: descriptionSchema.optional(),
    category: categorySchema.optional(),
    keywords: keywordsSchema.optional(),
    agentVisible: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, '至少修改一个字段');
export const listSchema = z
  .object({
    q: z.string().max(200).default(''),
    limit: z.coerce.number().int().min(1).max(100).default(30),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();
export type ListQuery = z.infer<typeof listSchema>;
/**
 * How a picture entered the library: `upload` by an administrator (panel, API,
 * CLI or MCP), `chat` as a member's picture handed to a generation, `tool` as a
 * picture a tool returned (avatar, web page, MCP) handed to one, `generation`
 * as model output, including one sent to a chat and handed back from there.
 */
export const imageAssetSources = ['upload', 'chat', 'tool', 'generation'] as const;
export type ImageAssetSource = (typeof imageAssetSources)[number];
/** `sources` keeps assets of any listed source; absent keeps every asset. */
export type ImageListQuery = ListQuery & { sources?: readonly ImageAssetSource[] | undefined };
export type Page<T> = { items: T[]; total: number; limit: number; offset: number };
export type PromptAsset = {
  id: string;
  name: string;
  body: string;
  description: string;
  category: string;
  /** Whether the agent may discover and use this prompt; promotion is an admin action. */
  agentVisible: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};
export type ImageAsset = {
  id: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  description: string;
  category: string;
  keywords: string;
  /** Whether the agent may discover and use this asset; promotion is an admin action. */
  agentVisible: boolean;
  source: ImageAssetSource;
  generationId: string | null;
  outputIndex: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

/** Internal snapshot entry, with the complete text for literal search. */
export type AgentPromptAsset = Pick<PromptAsset, 'id' | 'name' | 'description' | 'category' | 'body'>;

/** A template the agent may use, with a bounded preview of its body. */
export type AgentPromptSummary = AgentPromptAsset & { body_truncated: boolean; body_length: number };

/** What the agent sees of one library asset: text metadata only, never bytes. */
export type AgentAssetSummary = {
  id: string;
  name: string;
  description: string;
  category: string;
  keywords: string;
};

/**
 * Public generation intent. The abstraction is intentionally lossy: these three
 * enums are the only generation controls the core exposes, and every provider
 * adapter maps them onto its own vendor parameters. `aspectRatio` and the two
 * size controls are distinct: `resolution` is a *quality* class (OpenRouter's
 * `quality`), while `outputSize` is the *pixel volume* intent — a normalized
 * tier that an adapter either forwards as a `resolution` enum or expands into
 * explicit `size` pixels (`src/size.ts`). `sizeControl` on the model says which
 * of those two shapes the endpoint accepts. Provider-specific concepts (seed,
 * sampler, LoRA, arbitrary width/height, ...) stay with the adapter via
 * `extendedData` — never in this schema.
 */
export const aspectRatios = ['auto', '1:1', '2:3', '3:2', '4:3', '3:4', '16:9', '9:16'] as const;
export type AspectRatio = (typeof aspectRatios)[number];
export const resolutionClasses = ['auto', 'low', 'medium', 'high'] as const;
export type ResolutionClass = (typeof resolutionClasses)[number];

/**
 * The normalized output-size vocabulary shared by every adapter. `'auto'` omits
 * the parameter entirely; the explicit tiers are stable names for pixel
 * volumes, never vendor strings: `'8K'` and friends are deliberately absent
 * because no configured host renders them.
 */
export const outputSizes = ['auto', '512', '768', '1K', '1.5K', '2K', '4K'] as const;
export type OutputSize = (typeof outputSizes)[number];

/**
 * How one endpoint accepts `outputSize`: `none` ignores it, `resolution`
 * forwards it as the vendor's normalized `resolution` enum, and `pixels`
 * expands it into an explicit `size` ("WIDTHxHEIGHT") and therefore must not
 * send `aspect_ratio` beside it.
 */
export const sizeControls = ['none', 'resolution', 'pixels'] as const;
export type SizeControl = (typeof sizeControls)[number];

/** The explicit tiers a `pixels` endpoint may advertise; providers derive the rest. */
const pixelOutputSizes: ReadonlySet<string> = new Set(['1K', '2K', '4K']);

/**
 * Provider-specific escape hatch. The core validates the container shape only:
 * the active adapter interprets every value, nothing is portable across
 * providers, and there is deliberately no core-level per-provider registry.
 */
export const extendedDataSchema = z.record(z.string(), z.unknown());

/**
 * The most images one generation may ask for. The worker sends one upstream call
 * per image (`imagesPerCall: 1`), so this is the core's own bound and has nothing
 * to do with how many images a vendor returns for a single call.
 */
export const MAX_OUTPUT_COUNT = 10;

export const modelCapabilitySchema = z
  .object({
    imageInput: z.boolean(),
    maxInputImages: z.number().int().min(0).max(16),
    /** The operator's cap on one generation's images, up to `MAX_OUTPUT_COUNT`. */
    maxOutputs: z.number().int().min(1).max(MAX_OUTPUT_COUNT),
    aspectRatios: z.array(z.enum(aspectRatios)).min(1),
    resolutionClasses: z.array(z.enum(resolutionClasses)).min(1),
    /** Absent means `none`: the endpoint takes no size parameter at all. */
    sizeControl: z.enum(sizeControls).optional(),
    /** Absent means `['auto']`: only the implicit "let the provider decide" tier. */
    outputSizes: z.array(z.enum(outputSizes)).min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const sizes = value.outputSizes;
    if (sizes === undefined) {
      return;
    }
    const control = value.sizeControl ?? 'none';
    if (!sizes.includes('auto')) {
      ctx.addIssue({ code: 'custom', message: "分辨率档位必须包含 'auto'" });
    }
    if (control === 'none' && sizes.length !== 1) {
      ctx.addIssue({ code: 'custom', message: "不支持分辨率控制的模型只能声明 'auto'" });
    }
    if (control === 'pixels') {
      for (const size of sizes) {
        if (size !== 'auto' && !pixelOutputSizes.has(size)) {
          ctx.addIssue({ code: 'custom', message: `显式像素模型不支持分辨率档位 ${size}` });
        }
      }
    }
  });
export type ModelCapability = z.infer<typeof modelCapabilitySchema>;

/** The declared control, defaulting to `none` when a legacy config omits it. */
export function effectiveSizeControl(capabilities: ModelCapability): SizeControl {
  return capabilities.sizeControl ?? 'none';
}

/** The declared tiers, defaulting to `['auto']` when a legacy config omits them. */
export function effectiveOutputSizes(capabilities: ModelCapability): readonly OutputSize[] {
  return capabilities.outputSizes ?? ['auto'];
}
export const modelDefinitionSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    name: nameSchema,
    description: z.string().max(1000).optional(),
    provider: z.literal('openrouter'),
    upstreamModel: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
    credentialRef: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    providerTag: z.string().regex(/^[a-zA-Z0-9_-]{1,80}(?:\/[a-zA-Z0-9_-]{1,80})?$/),
    capabilities: modelCapabilitySchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.capabilities.imageInput && value.capabilities.maxInputImages > 0) {
      ctx.addIssue({ code: 'custom', message: '不支持图片输入的模型不能声明输入图片上限' });
    }
  });
export type ModelDefinition = z.infer<typeof modelDefinitionSchema>;
export type PublicModel = Omit<ModelDefinition, 'credentialRef'>;
export const generationCreateSchema = z
  .object({
    authoredPrompt: z.string().min(1).max(MAX_PROMPT_LENGTH),
    modelId: z.string().min(1).max(80),
    aspectRatio: z.enum(aspectRatios).default('auto'),
    resolution: z.enum(resolutionClasses).default('auto'),
    outputSize: z.enum(outputSizes).default('auto'),
    outputCount: z.number().int().min(1).max(MAX_OUTPUT_COUNT).default(1),
    /**
     * Explicit input images as asset ids. This is the intent-level form of
     * "optional input images"; the `{{image:UUID}}` prompt syntax remains the
     * inline alternative. Both merge into one ordered, de-duplicated list.
     */
    inputImages: z.array(z.string().uuid()).max(16).default([]),
    extendedData: extendedDataSchema.optional(),
  })
  .strict();
export type GenerationInput = z.infer<typeof generationCreateSchema>;
export const idempotencyKeySchema = z.string().regex(/^[a-zA-Z0-9._:-]{1,128}$/, '幂等键必须为1..128位安全字符');

/**
 * Ownership vocabulary. `source` names the calling surface (for example "admin"
 * or "agent"), `scopes` are checked per operation, and `privileged` marks an
 * actor the host vouches for (it bypasses per-scope checks). The core never
 * interprets these values beyond equality and scope membership.
 */
export const generationScopes = [
  'asset:read',
  'asset:write',
  'asset:delete',
  'generation:read',
  'generation:create',
  'model:read',
] as const;
export type GenerationScope = (typeof generationScopes)[number];
export const generationSourceSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z][a-z0-9._-]*$/);
export type GenerationSource = string;
export type GenerationActor = {
  id: string;
  name: string;
  source: GenerationSource;
  scopes: readonly GenerationScope[];
  privileged: boolean;
};

export type GenerationSnapshot = {
  schemaVersion: 1;
  authored: GenerationInput;
  resolvedPrompt: string;
  finalPrompt: string;
  promptAssets: Omit<PromptAsset, 'agentVisible'>[];
  imageAssets: ImageAsset[];
  model: ModelDefinition;
  configVersion: string;
  requestSemantics: { adapterVersion: 1 | 2 | 3; calls: number; imagesPerCall: 1; appendedInstructions: string[] };
};
export const generationStatuses = ['queued', 'running', 'succeeded', 'partial', 'failed', 'interrupted'] as const;
export type GenerationStatus = (typeof generationStatuses)[number];
export type AttemptStatus = 'running' | 'succeeded' | 'failed' | 'interrupted';
export type SafeError = { code: string; message: string; stage?: 'input' | 'provider' | 'storage' | 'interrupted' };
export type GenerationAttempt = {
  id: string;
  generationId: string;
  round: number;
  itemIndex: number;
  status: AttemptStatus;
  startedAt: string;
  finishedAt: string | null;
  error: SafeError | null;
  providerRequestId: string | null;
  usage: Record<string, number> | null;
  outputAssetId: string | null;
};
export type Generation = {
  id: string;
  status: GenerationStatus;
  source: GenerationSource;
  actorName: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  snapshot: GenerationSnapshot;
  attempts: GenerationAttempt[];
  outputs: ImageAsset[];
  error: SafeError | null;
  round: number;
};
/** One generation without its snapshot, attempts and output metadata, for browsing a long history. */
export type GenerationSummary = {
  id: string;
  status: GenerationStatus;
  source: GenerationSource;
  createdAt: string;
  modelId: string;
  /** The first `SUMMARY_PROMPT_PREVIEW_LENGTH` characters of the authored prompt. */
  authoredPrompt: string;
  authoredPromptTruncated: boolean;
  /** Inline and explicit input images in order, named as they were at submission. */
  inputAssets: { id: string; name: string }[];
  outputAssetIds: string[];
};
/** Every present filter must match. */
export type GenerationListQuery = ListQuery & {
  status?: GenerationStatus | undefined;
  source?: GenerationSource | undefined;
  /** Exact id of the configured model. */
  modelId?: string | undefined;
  /** Generations that took this image as input, inline or explicit. */
  inputAssetId?: string | undefined;
  /** Inclusive lower bound on `createdAt`, a UTC ISO-8601 instant. */
  createdFrom?: string | undefined;
  /** Exclusive upper bound on `createdAt`, a UTC ISO-8601 instant. */
  createdTo?: string | undefined;
};
export type ResolvedInput = { snapshot: GenerationSnapshot };
export type ErrorResponse = { error: SafeError };

export type Reference = { kind: 'prompt' | 'image'; id: string; token: string; start: number; end: number };
/**
 * The in-place label an inline `{{image:UUID}}` reference becomes in the final
 * prompt; `N` is the image's 1-based position in the ordered input list, so the
 * image model can read which sentence a reference image belongs to. Repeated
 * references to the same image share one label.
 */
export const IMAGE_REFERENCE_LABEL = '图';
export function imageReferenceLabel(ordinal: number): string {
  return `${IMAGE_REFERENCE_LABEL} ${ordinal}`;
}
export function referenceToken(kind: Reference['kind'], id: string): string {
  return `{{${kind}:${id}}}`;
}
export function scanReferences(text: string): Reference[] {
  const pattern = /\{\{(prompt|image):([0-9a-fA-F-]{36})\}\}/g;
  const references: Reference[] = [];
  let match: RegExpExecArray | null = pattern.exec(text);
  while (match !== null) {
    const id = idSchema.parse(match[2]);
    references.push({
      kind: match[1] as Reference['kind'],
      id: id.toLowerCase(),
      token: match[0],
      start: match.index,
      end: pattern.lastIndex,
    });
    match = pattern.exec(text);
  }
  const remainder = text.replace(pattern, '');
  if (remainder.includes('{{') || remainder.includes('}}')) {
    throw new Error('素材引用语法损坏；请使用 {{prompt:UUID}} 或 {{image:UUID}}');
  }
  return references;
}
export function removeReference(text: string, kind: Reference['kind'], id: string): string {
  const refs = scanReferences(text).filter((ref) => ref.kind === kind && ref.id === id.toLowerCase());
  for (const ref of refs.reverse()) {
    text = text.slice(0, ref.start) + text.slice(ref.end);
  }
  return text;
}
export function assertGenerationFitsCapability(model: ModelDefinition, input: GenerationInput): void {
  if (input.outputCount > model.capabilities.maxOutputs) {
    throw new Error(`输出数量超过模型上限（${model.capabilities.maxOutputs}）`);
  }
  if (!model.capabilities.aspectRatios.includes(input.aspectRatio)) {
    throw new Error(`模型不支持画面比例 ${input.aspectRatio}`);
  }
  if (!model.capabilities.resolutionClasses.includes(input.resolution)) {
    throw new Error(`模型不支持质量档位 ${input.resolution}`);
  }
  if (input.outputSize !== 'auto' && !effectiveOutputSizes(model.capabilities).includes(input.outputSize)) {
    throw new Error(`模型不支持分辨率 ${input.outputSize}`);
  }
}
