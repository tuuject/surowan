import { effectiveSizeControl } from './contracts.ts';
import { AppError } from './errors.ts';
import type { ImageProviderAdapter, ProviderImage, ProviderInvocation } from './provider.ts';
import { pixelSizeFor } from './size.ts';

/**
 * OpenRouter adapter: the first provider plugin over the lossy core API.
 * Verified 2026-10-03 against POST https://openrouter.ai/api/v1/images with
 * { model, prompt, n, aspect_ratio?, quality?, resolution?, size?, input_references?, provider?, <extended> }.
 *
 * Intent mapping (the core's aspectRatio/resolution/outputSize are classes, not pixels):
 *   aspectRatio -> aspect_ratio; ratios the vendor does not offer must not be routed here —
 *   models declare supported ratios in their capabilities and the core rejects
 *   the rest before a paid call. resolution -> quality ('auto' passthrough).
 *   outputSize -> the endpoint's `sizeControl`: 'resolution' forwards the
 *   normalized tier as `resolution` beside aspect_ratio, 'pixels' expands it
 *   into an explicit `size` and sends no aspect_ratio at all (the vendor treats
 *   explicit pixels as authoritative and rejects a mismatched ratio).
 * extendedData entries are merged into the body top level: this adapter treats
 * them as extra OpenAI image parameters and never lets them shadow reserved keys.
 */
export const OPENROUTER_IMAGES_ENDPOINT = 'https://openrouter.ai/api/v1/images';
/** 3 adds `resolution`/`size` request semantics for the output-size intent. */
export const ADAPTER_VERSION = 3 as const;

export const ADAPTER_ID = 'openrouter' as const;

/** Parameter names owned by the adapter; extendedData may never shadow them. */
const RESERVED_BODY_KEYS = new Set([
  'model',
  'prompt',
  'n',
  'size',
  'aspect_ratio',
  'resolution',
  'quality',
  'input_references',
  'provider',
]);

export function buildImageRequestBody(invocation: ProviderInvocation): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: invocation.model.upstreamModel,
    prompt: invocation.prompt,
    n: 1,
    provider: { only: [invocation.model.providerTag], allow_fallbacks: false },
  };
  const sizeControl = effectiveSizeControl(invocation.model.capabilities);
  if (sizeControl === 'pixels' && invocation.outputSize !== 'auto') {
    // Explicit pixels are authoritative: a mismatched aspect_ratio would be a 400.
    const pixels = pixelSizeFor(invocation.outputSize, invocation.aspectRatio);
    if (pixels !== null) {
      body.size = `${pixels.width}x${pixels.height}`;
    }
  } else {
    if (invocation.aspectRatio !== 'auto') {
      body.aspect_ratio = invocation.aspectRatio;
    }
    if (sizeControl === 'resolution' && invocation.outputSize !== 'auto') {
      body.resolution = invocation.outputSize;
    }
  }
  if (invocation.resolution !== 'auto') {
    body.quality = invocation.resolution;
  }
  if (invocation.extendedData !== undefined) {
    for (const [key, value] of Object.entries(invocation.extendedData)) {
      if (RESERVED_BODY_KEYS.has(key)) {
        continue;
      }
      body[key] = value;
    }
  }
  if (invocation.inputImages.length > 0) {
    body.input_references = invocation.inputImages.map((image) => ({
      type: 'image_url',
      image_url: { url: `data:${image.mime};base64,${image.base64}` },
    }));
  }
  return body;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

async function readTextOrNull(response: Response): Promise<string | null> {
  try {
    return await response.text();
  } catch {
    return null;
  }
}

function numericUsage(value: unknown): Record<string, number> | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const usage: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      usage[key] = entry;
    }
  }
  return Object.keys(usage).length > 0 ? usage : null;
}

export type ProviderCallKind = 'http' | 'interrupted' | 'protocol';

export class ProviderCallError extends AppError {
  readonly kind: ProviderCallKind;
  /**
   * What an answered but unusable response still reported. The vendor bills
   * the call regardless, so the attempt records them like a successful one.
   */
  readonly providerRequestId: string | null;
  readonly usage: Record<string, number> | null;

  constructor(
    kind: ProviderCallKind,
    code: string,
    message: string,
    reported: Pick<ProviderImage, 'providerRequestId' | 'usage'> = { providerRequestId: null, usage: null },
  ) {
    super(code, message, kind === 'interrupted' ? 'interrupted' : 'provider');
    this.name = 'ProviderCallError';
    this.kind = kind;
    this.providerRequestId = reported.providerRequestId;
    this.usage = reported.usage;
  }
}

/**
 * The Phase 1 adapter set holds exactly this adapter; `ModelDefinition.provider`
 * is validated against `ADAPTER_ID` by the config schema. Future plugins add
 * their own adapter module — the core stays vendor-agnostic.
 */
export function createOpenRouterAdapter(options: {
  fetchImpl: typeof fetch;
  endpoint?: string;
  userAgent?: string;
}): ImageProviderAdapter & {
  endpoint: string;
  adapterVersion: typeof ADAPTER_VERSION;
} {
  const fetchImpl = options.fetchImpl;
  const endpoint = options.endpoint ?? OPENROUTER_IMAGES_ENDPOINT;

  async function generate(invocation: ProviderInvocation): Promise<ProviderImage> {
    const body = buildImageRequestBody(invocation);
    const capture = invocation.capture;
    capture?.request(body);
    const timeout = AbortSignal.timeout(invocation.timeoutMs);
    const signal = AbortSignal.any([invocation.signal, timeout]);

    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          ...(options.userAgent === undefined ? {} : { 'user-agent': options.userAgent }),
          authorization: `Bearer ${invocation.credential}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw new ProviderCallError('interrupted', 'provider_interrupted', '上游调用超时或被中断，结果不确定');
      }
      throw new ProviderCallError('interrupted', 'provider_unreachable', '无法连接上游服务，结果不确定');
    }

    if (!response.ok) {
      // The error body is read only for the debug snapshot; the stored error
      // stays our own text and never carries what the vendor wrote.
      if (capture !== undefined) {
        capture.response({ status: response.status, body: await readTextOrNull(response) });
      }
      throw new ProviderCallError('http', 'provider_http_error', `上游返回 HTTP ${response.status}`);
    }

    const text = await readTextOrNull(response);
    capture?.response({ status: response.status, body: text });
    let payload: unknown;
    try {
      payload = text === null ? undefined : JSON.parse(text);
    } catch {
      payload = undefined;
    }
    if (payload === undefined) {
      throw new ProviderCallError('protocol', 'provider_protocol_error', '上游响应无法解析');
    }

    const record = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
    const data = Array.isArray(record.data) ? record.data : [];
    const first =
      data.length > 0 && typeof data[0] === 'object' && data[0] !== null ? (data[0] as Record<string, unknown>) : null;
    const headerRequestId = response.headers.get('x-request-id') ?? response.headers.get('x-openrouter-request-id');
    const bodyRequestId = typeof record.id === 'string' ? record.id : null;
    // Read before the image check: an answer without an image may still have been billed.
    const reported = { providerRequestId: headerRequestId ?? bodyRequestId, usage: numericUsage(record.usage) };
    const base64 = first !== null && typeof first.b64_json === 'string' ? first.b64_json : null;
    if (base64 === null || base64.length === 0) {
      throw new ProviderCallError('protocol', 'provider_protocol_error', '上游响应缺少图像数据', reported);
    }
    const mediaType = first !== null && typeof first.media_type === 'string' ? first.media_type : null;

    return { base64, mediaType, ...reported };
  }

  return { id: ADAPTER_ID, generate, endpoint, adapterVersion: ADAPTER_VERSION };
}
