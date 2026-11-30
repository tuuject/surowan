/**
 * The capability refresh behind 同步能力: for each saved model, take the
 * capabilities of the OpenRouter endpoint that matches both its upstream model
 * and its provider tag, and report what happened to every row.
 *
 * Nothing here writes: the page puts the merged rows into the draft and the
 * existing save applies them, so the operator keeps the last word on their own
 * configuration file.
 */
import type { ImageCatalogEndpoint, ImageModelCapabilities } from '@/lib/api/images.ts';
import type { EditableModel } from './shared.ts';

/** One upstream model's endpoints, or why they could not be read. */
export type EndpointFetch =
  | { readonly ok: true; readonly endpoints: readonly ImageCatalogEndpoint[] }
  | { readonly ok: false; readonly error: string };

/** Keyed by `upstreamModel`: the page reads each distinct one once. */
export type EndpointFetches = ReadonlyMap<string, EndpointFetch>;

export type SyncStatus = 'updated' | 'unchanged' | 'unavailable' | 'missing' | 'failed';

export interface SyncResult {
  /** `EditableModel.key`: the row the note belongs to. */
  readonly key: string;
  readonly status: SyncStatus;
  /** The endpoint's `unavailableReason` (`unavailable`) or the read error (`failed`). */
  readonly reason?: string;
}

/** Equal when the operator would see no difference: a ratio or size list is a set of choices. */
function sameValues(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.length === right.length && left.every((value) => right.includes(value));
}

/**
 * Structural comparison of two capability sets. A field the row never had
 * (`sizeControl` / `outputSizes` on a model saved before they existed) differs
 * from any value the endpoint reports, so that legacy row counts as updated.
 */
export function sameCapabilities(left: ImageModelCapabilities, right: ImageModelCapabilities): boolean {
  return (
    left.imageInput === right.imageInput &&
    left.maxInputImages === right.maxInputImages &&
    left.maxOutputs === right.maxOutputs &&
    left.sizeControl === right.sizeControl &&
    sameValues(left.aspectRatios, right.aspectRatios) &&
    sameValues(left.resolutionClasses, right.resolutionClasses) &&
    sameValues(left.outputSizes, right.outputSizes)
  );
}

/**
 * Merge the catalog into the draft. A row the catalog cannot answer for is
 * returned untouched with a result that says why; only a found, available
 * endpoint replaces capabilities, and only when they actually differ, so a
 * no-op sync never makes the draft dirty.
 */
export function syncModelCapabilities(
  models: readonly EditableModel[],
  fetches: EndpointFetches,
): { models: EditableModel[]; results: SyncResult[] } {
  const results: SyncResult[] = [];
  const merged = models.map((model) => {
    const fetch = fetches.get(model.upstreamModel);
    if (fetch === undefined || !fetch.ok) {
      results.push({
        key: model.key,
        status: 'failed',
        ...(fetch === undefined ? {} : { reason: fetch.error }),
      });
      return model;
    }
    const endpoint = fetch.endpoints.find((entry) => entry.providerTag === model.providerTag);
    if (endpoint === undefined) {
      results.push({ key: model.key, status: 'missing' });
      return model;
    }
    if (endpoint.unavailableReason !== null) {
      results.push({ key: model.key, status: 'unavailable', reason: endpoint.unavailableReason });
      return model;
    }
    if (sameCapabilities(model.capabilities, endpoint.capabilities)) {
      results.push({ key: model.key, status: 'unchanged' });
      return model;
    }
    results.push({ key: model.key, status: 'updated' });
    return { ...model, capabilities: endpoint.capabilities };
  });
  return { models: merged, results };
}
