import type { ProviderPayloadAudit, ProviderResponseSnapshot } from '@surowan/image-service';
import { serializeModelRequestForAudit } from '../../platform/models/request-audit.ts';

/** Bounds a response body that is not JSON, e.g. a proxy's HTML error page. */
export const IMAGE_RESPONSE_TEXT_LIMIT = 64 * 1024;

/**
 * Image generation's debug payloads, recorded under the same switch and in the
 * same audit format as model call payloads: inline images become digests and
 * never reach the database.
 */
export function createImagePayloadAudit(enabled: () => boolean): ProviderPayloadAudit {
  return {
    enabled,
    serializeRequest: serializeModelRequestForAudit,
    serializeResponse: serializeImageResponseForAudit,
  };
}

/**
 * `{ status, body }` with the JSON body as a value, or `{ status, body_text }`
 * when the body is not JSON. `body` is null when it could not be read.
 */
export function serializeImageResponseForAudit(response: ProviderResponseSnapshot): string {
  if (response.body === null) {
    return JSON.stringify({ status: response.status, body: null });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    const truncated = response.body.length > IMAGE_RESPONSE_TEXT_LIMIT;
    return JSON.stringify({
      status: response.status,
      body_text: truncated ? response.body.slice(0, IMAGE_RESPONSE_TEXT_LIMIT) : response.body,
      ...(truncated ? { body_text_length: response.body.length } : {}),
    });
  }
  return serializeModelRequestForAudit({ status: response.status, body: parsed });
}
