import { describe, expect, test } from 'vitest';
import type { ImageCatalogEndpoint, ImageModelCapabilities } from '@/lib/api/images.ts';
import type { EditableModel } from './shared.ts';
import { type EndpointFetch, type EndpointFetches, syncModelCapabilities } from './sync.ts';

/**
 * The capability refresh merges catalog endpoints into the draft. Every case
 * here is a way that merge can go wrong: matching the wrong provider, dropping
 * a field the operator owns, touching a row the catalog has nothing to say
 * about, or letting one failed upstream hide another model's update.
 */

function capabilities(overrides: Partial<ImageModelCapabilities> = {}): ImageModelCapabilities {
  return {
    imageInput: true,
    maxInputImages: 3,
    maxOutputs: 1,
    aspectRatios: ['auto', '1:1'],
    resolutionClasses: ['auto'],
    sizeControl: 'resolution',
    outputSizes: ['auto', '1K'],
    ...overrides,
  };
}

function model(overrides: Partial<EditableModel> = {}): EditableModel {
  return {
    key: 'row-1',
    id: 'acme-paint',
    name: 'Acme Paint',
    provider: 'openrouter',
    upstreamModel: 'acme/paint',
    credentialRef: 'openrouter',
    providerTag: 'acme',
    capabilities: capabilities(),
    description: '',
    ...overrides,
  };
}

function endpoint(overrides: Partial<ImageCatalogEndpoint> = {}): ImageCatalogEndpoint {
  return {
    id: 'acme-paint',
    providerTag: 'acme',
    providerName: 'Acme',
    capabilities: capabilities(),
    unavailableReason: null,
    ...overrides,
  };
}

function found(...endpoints: readonly ImageCatalogEndpoint[]): EndpointFetch {
  return { ok: true, endpoints: [...endpoints] };
}

/** What the page hands the merge: one entry per distinct upstream model. */
function fetches(entries: readonly (readonly [string, EndpointFetch])[]): EndpointFetches {
  return new Map(entries);
}

describe('syncModelCapabilities', () => {
  test('a model saved before the size fields gains them from its endpoint', () => {
    // The legacy row: no `sizeControl` / `outputSizes` at all.
    const legacy = model({
      capabilities: {
        imageInput: true,
        maxInputImages: 3,
        maxOutputs: 1,
        aspectRatios: ['auto', '1:1'],
        resolutionClasses: ['auto'],
      },
    });
    const lookups: EndpointFetches = fetches([
      ['acme/paint', found(endpoint({ capabilities: capabilities({ sizeControl: 'pixels' }) }))],
    ]);

    const merged = syncModelCapabilities([legacy], lookups);

    expect(merged.results).toEqual([{ key: 'row-1', status: 'updated' }]);
    expect(merged.models[0]?.capabilities).toStrictEqual(capabilities({ sizeControl: 'pixels' }));
  });

  test('capabilities that already match leave the row as it is', () => {
    const saved = model();
    const merged = syncModelCapabilities([saved], fetches([['acme/paint', found(endpoint())]]));

    expect(merged.results).toEqual([{ key: 'row-1', status: 'unchanged' }]);
    expect(merged.models[0]).toStrictEqual(saved);
  });

  test('a different order of the same choices is not a change', () => {
    const saved = model({ capabilities: capabilities({ aspectRatios: ['1:1', 'auto'] }) });
    const merged = syncModelCapabilities(
      [saved],
      fetches([['acme/paint', found(endpoint({ capabilities: capabilities({ aspectRatios: ['auto', '1:1'] }) }))]]),
    );

    expect(merged.results).toEqual([{ key: 'row-1', status: 'unchanged' }]);
    expect(merged.models[0]).toStrictEqual(saved);
  });

  test('two models on one upstream model keep their own provider', () => {
    const acme = model({ key: 'row-acme', providerTag: 'acme' });
    const beta = model({ key: 'row-beta', id: 'beta-paint', providerTag: 'beta' });
    const merged = syncModelCapabilities(
      [acme, beta],
      fetches([
        [
          'acme/paint',
          found(
            endpoint({ providerTag: 'acme', capabilities: capabilities({ maxOutputs: 4 }) }),
            endpoint({ providerTag: 'beta', capabilities: capabilities({ maxOutputs: 2 }) }),
          ),
        ],
      ]),
    );

    expect(merged.results.map((result) => result.status)).toEqual(['updated', 'updated']);
    expect(merged.models.map((row) => row.capabilities.maxOutputs)).toEqual([4, 2]);
    expect(merged.models.map((row) => row.providerTag)).toEqual(['acme', 'beta']);
  });

  test('a provider that is gone from the upstream catalog is reported missing', () => {
    const saved = model({ providerTag: 'gone' });
    const merged = syncModelCapabilities([saved], fetches([['acme/paint', found(endpoint())]]));

    expect(merged.results).toEqual([{ key: 'row-1', status: 'missing' }]);
    expect(merged.models[0]).toStrictEqual(saved);
  });

  test('an unavailable endpoint keeps the row and carries the reason', () => {
    const saved = model();
    const merged = syncModelCapabilities(
      [saved],
      fetches([['acme/paint', found(endpoint({ unavailableReason: '此模型仅输出矢量图' }))]]),
    );

    expect(merged.results).toEqual([{ key: 'row-1', status: 'unavailable', reason: '此模型仅输出矢量图' }]);
    expect(merged.models[0]).toStrictEqual(saved);
  });

  test('one upstream failing still lets the others sync', () => {
    const acme = model({ key: 'row-acme' });
    const other = model({ key: 'row-other', upstreamModel: 'other/paint', providerTag: 'other' });
    const merged = syncModelCapabilities(
      [acme, other],
      fetches([
        ['acme/paint', { ok: false, error: 'HTTP 500' }],
        ['other/paint', found(endpoint({ providerTag: 'other', capabilities: capabilities({ maxOutputs: 6 }) }))],
      ]),
    );

    expect(merged.results).toEqual([
      { key: 'row-acme', status: 'failed', reason: 'HTTP 500' },
      { key: 'row-other', status: 'updated' },
    ]);
    expect(merged.models[0]).toStrictEqual(acme);
    expect(merged.models[1]?.capabilities.maxOutputs).toBe(6);
  });

  test('an upstream the fetch never covered fails without inventing a reason', () => {
    const merged = syncModelCapabilities([model()], new Map());

    expect(merged.results).toEqual([{ key: 'row-1', status: 'failed' }]);
  });

  test('an update replaces only the capabilities', () => {
    const saved = model({ description: 'fits textures', credentialRef: 'openrouter-alt' });
    const merged = syncModelCapabilities(
      [saved],
      fetches([['acme/paint', found(endpoint({ capabilities: capabilities({ maxOutputs: 9 }) }))]]),
    );

    expect(merged.models[0]).toStrictEqual({
      ...saved,
      capabilities: capabilities({ maxOutputs: 9 }),
    });
  });

  test('rows keep their order, one result each', () => {
    const rows = [model({ key: 'a' }), model({ key: 'b', providerTag: 'beta' }), model({ key: 'c' })];
    const merged = syncModelCapabilities(rows, fetches([['acme/paint', found(endpoint())]]));

    expect(merged.models.map((row) => row.key)).toEqual(['a', 'b', 'c']);
    expect(merged.results.map((result) => result.key)).toEqual(['a', 'b', 'c']);
    expect(merged.results.map((result) => result.status)).toEqual(['unchanged', 'missing', 'unchanged']);
  });
});
