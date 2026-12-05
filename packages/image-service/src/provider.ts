import type { AspectRatio, ModelDefinition, OutputSize, ResolutionClass } from './contracts.ts';
import type { AllowedMime } from './image-store.ts';

/**
 * The seam between the core and provider plugins. The core assembles one
 * invocation per output item from the frozen snapshot and knows nothing about
 * how the adapter maps it onto a vendor API: aspectRatio/resolution/outputSize
 * are intent classes, `extendedData` is interpreted solely by the adapter, and
 * results are normalized back into `ProviderImage`.
 */
export type ProviderInvocation = {
  model: ModelDefinition;
  credential: string;
  prompt: string;
  /** Reference images already verified and re-encoded by the core. */
  inputImages: Array<{ mime: AllowedMime; base64: string }>;
  aspectRatio: AspectRatio;
  /** Quality class, mapped to the vendor's `quality` parameter. */
  resolution: ResolutionClass;
  /** Pixel-volume intent, mapped per the model's `sizeControl`. */
  outputSize: OutputSize;
  /** Opaque adapter-owned payload; the core never inspects it. */
  extendedData: Record<string, unknown> | undefined;
  /** Milliseconds before the call is abandoned as an uncertain (interrupted) call. */
  timeoutMs: number;
  /** Caller-owned abort signal, e.g. server shutdown. */
  signal: AbortSignal;
  /**
   * Present only while the host records debug payloads. The adapter reports the
   * request body it sends and the HTTP status and text it gets back, exactly as
   * exchanged; the core decides what is stored. Credentials travel in headers,
   * which are never reported.
   */
  capture?: ProviderExchangeCapture;
};

export type ProviderExchangeCapture = {
  request(body: unknown): void;
  /** `body` is null when the response text could not be read. */
  response(response: ProviderResponseSnapshot): void;
};

export type ProviderResponseSnapshot = { status: number; body: string | null };

/**
 * The host's debug payload recorder. The core asks `enabled()` when a provider
 * call starts and again before each write, so switching recording off also
 * stops snapshots of calls already in flight. The serializers own the stored
 * format and must not keep inline image bytes.
 */
export type ProviderPayloadAudit = {
  enabled(): boolean;
  serializeRequest(body: unknown): string;
  serializeResponse(response: ProviderResponseSnapshot): string;
};

export type ProviderImage = {
  base64: string;
  /** What the vendor claimed; the core still verifies the actual bytes. */
  mediaType: string | null;
  providerRequestId: string | null;
  usage: Record<string, number> | null;
};

export type ImageProviderAdapter = {
  /** Adapter identity, matching `ModelDefinition.provider`. */
  readonly id: string;
  generate(invocation: ProviderInvocation): Promise<ProviderImage>;
};
