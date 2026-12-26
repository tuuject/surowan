/**
 * Public surface of the image generation core. Adapters (host plugin, Admin API)
 * import from here; the core has no knowledge of hosts, HTTP or Telegram.
 */

export {
  createImageService,
  createPromptService,
  toAgentAssetSummary,
  toAgentPromptSummary,
  toImageAsset,
  toPromptAsset,
} from './assets.ts';
export type { ImageConfigHandle, ImageConfigSnapshot } from './config.ts';
export { createImageConfigSnapshot, ImageConfigStore } from './config.ts';
export type {
  AgentAssetSummary,
  AgentPromptAsset,
  AgentPromptSummary,
  AspectRatio,
  AttemptStatus,
  ErrorResponse,
  Generation,
  GenerationActor,
  GenerationAttempt,
  GenerationInput,
  GenerationListQuery,
  GenerationScope,
  GenerationSnapshot,
  GenerationSource,
  GenerationStatus,
  GenerationSummary,
  ImageAsset,
  ImageAssetSource,
  ImageListQuery,
  ListQuery,
  ModelCapability,
  ModelDefinition,
  OutputSize,
  Page,
  PromptAsset,
  PublicModel,
  Reference,
  ResolutionClass,
  ResolvedInput,
  SafeError,
  SizeControl,
} from './contracts.ts';
export {
  AGENT_PROMPT_PREVIEW_LENGTH,
  aspectRatios,
  assertGenerationFitsCapability,
  effectiveOutputSizes,
  effectiveSizeControl,
  generationCreateSchema,
  generationScopes,
  generationSourceSchema,
  generationStatuses,
  IMAGE_REFERENCE_LABEL,
  idempotencyKeySchema,
  idSchema,
  imageAssetSources,
  imageCreateSchema,
  imageReferenceLabel,
  imageUpdateSchema,
  KEYWORDS_LINE_MAX,
  listSchema,
  MAX_OUTPUT_COUNT,
  MAX_PROMPT_LENGTH,
  maxUploadImageBytes,
  modelCapabilitySchema,
  modelDefinitionSchema,
  outputSizes,
  promptBodySchema,
  promptCreateSchema,
  promptUpdateSchema,
  referenceToken,
  removeReference,
  resolutionClasses,
  SUMMARY_PROMPT_PREVIEW_LENGTH,
  scanReferences,
  sizeControls,
} from './contracts.ts';
export type { ImageCore, ImageCoreOptions } from './core.ts';
export { createImageCore } from './core.ts';
export type { ImageDatabase } from './db.ts';
export {
  AppError,
  configUnavailable,
  conflict,
  forbidden,
  inputError,
  notFound,
  providerFailure,
  storageFailure,
} from './errors.ts';
export type { AttemptPayload } from './generations.ts';
export {
  assertIdempotencyKey,
  computeStatus,
  createGenerationService,
  fingerprintOf,
  firstError,
} from './generations.ts';
export type { AllowedMime, StoredImage, VerifiedImage } from './image-store.ts';
export { decodeBase64Image, IMAGE_PREVIEW_VERSION, ImageStore } from './image-store.ts';
export {
  ADAPTER_ID,
  ADAPTER_VERSION,
  buildImageRequestBody,
  createOpenRouterAdapter,
  OPENROUTER_IMAGES_ENDPOINT,
  ProviderCallError,
} from './openrouter.ts';
export type {
  ImageProviderAdapter,
  ProviderExchangeCapture,
  ProviderImage,
  ProviderInvocation,
  ProviderPayloadAudit,
  ProviderResponseSnapshot,
} from './provider.ts';
export { Redactor, redactWith } from './redactor.ts';
export { expandPrompt, resolveSnapshot } from './resolve.ts';
export {
  generationAttempts,
  generations,
  idempotencyKeys,
  imageSchema,
  images,
  prompts,
  safeInteger,
} from './schema.ts';
export { pixelSizeFor } from './size.ts';
export { GenerationWorker } from './worker/index.ts';
