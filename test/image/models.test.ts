import { buildImageRequestBody, modelDefinitionSchema } from '@surowan/image-service';
import { afterEach, expect, test, vi } from 'vitest';
import {
  listOpenRouterImageEndpoints,
  listOpenRouterImageModels,
} from '../../src/plugins/image/panel/model-discovery.ts';

const modelId = 'google/gemini-3.1-flash-image';
const parameters = {
  aspect_ratio: { type: 'enum', values: ['1:1', '16:9', '21:9'] },
  quality: { type: 'enum', values: ['low', 'high', 'ultra'] },
  input_references: { type: 'range', min: 0, max: 14 },
  n: { type: 'range', min: 1, max: 1 },
};
function mockEndpoints(supported = parameters) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      id: modelId,
      endpoints: [
        { provider_name: 'Google AI Studio', provider_tag: 'google-ai-studio', supported_parameters: supported },
      ],
    }),
  );
}
afterEach(() => vi.restoreAllMocks());

test('lists only image output models from the public Images API without credentials', async () => {
  const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      data: [
        { id: modelId, name: 'Nano Banana', architecture: { output_modalities: ['image'] } },
        { id: modelId, name: 'Nano Banana', architecture: { output_modalities: ['image'] } },
        { id: 'test/vision', name: 'Vision only', architecture: { output_modalities: ['text'] } },
      ],
    }),
  );
  expect(await listOpenRouterImageModels()).toEqual([{ id: modelId, name: 'Nano Banana' }]);
  expect(spy.mock.calls[0]?.[0]).toBe('https://openrouter.ai/api/v1/images/models');
  const options = spy.mock.calls[0]?.[1];
  expect(new Headers(options?.headers).has('authorization')).toBe(false);
  expect(options?.redirect).toBe('error');
  expect(options?.signal).toBeInstanceOf(AbortSignal);
});

test('uses endpoint routing tags and supported capabilities to produce a valid config and request', async () => {
  const spy = mockEndpoints();
  const endpoint = (await listOpenRouterImageEndpoints(modelId))[0]!;
  expect(spy.mock.calls[0]?.[0]).toBe(`https://openrouter.ai/api/v1/images/models/${modelId}/endpoints`);
  expect(endpoint.providerTag).toBe('google-ai-studio');
  expect(endpoint.capabilities).toEqual({
    imageInput: true,
    maxInputImages: 14,
    maxOutputs: 10,
    aspectRatios: ['auto', '1:1', '16:9'],
    resolutionClasses: ['auto', 'low', 'high'],
    sizeControl: 'none',
    outputSizes: ['auto'],
  });
  const model = modelDefinitionSchema.parse({
    id: endpoint.id,
    name: 'Nano Banana',
    provider: 'openrouter',
    upstreamModel: modelId,
    providerTag: endpoint.providerTag,
    credentialRef: 'openrouter',
    capabilities: endpoint.capabilities,
  });
  const body = buildImageRequestBody({
    model,
    prompt: 'landscape',
    aspectRatio: '16:9',
    resolution: 'high',
    outputSize: 'auto',
    inputImages: [],
    credential: 'test-key',
    timeoutMs: 1000,
    signal: new AbortController().signal,
    extendedData: { model: 'wrong/model', aspect_ratio: '1:1', size: 'bad', quality: 'low' },
  });
  expect(body).toEqual({
    model: modelId,
    prompt: 'landscape',
    n: 1,
    provider: { only: ['google-ai-studio'], allow_fallbacks: false },
    aspect_ratio: '16:9',
    quality: 'high',
  });
});

test('missing capabilities stay conservative and required inputs or vector-only outputs cannot be added', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      id: modelId,
      endpoints: [
        { provider_name: 'Default', provider_tag: 'default', supported_parameters: {} },
        {
          provider_name: 'Edit',
          provider_tag: 'edit',
          supported_parameters: { input_references: { type: 'range', min: 1, max: 1 } },
        },
        {
          provider_name: 'Vector',
          provider_tag: 'vector',
          supported_parameters: { output_format: { type: 'enum', values: ['svg'] } },
        },
      ],
    }),
  );
  const endpoints = await listOpenRouterImageEndpoints(modelId);
  expect(endpoints[0]?.capabilities).toEqual({
    imageInput: false,
    maxInputImages: 0,
    maxOutputs: 10,
    aspectRatios: ['auto'],
    resolutionClasses: ['auto'],
    sizeControl: 'none',
    outputSizes: ['auto'],
  });
  expect(endpoints[1]?.unavailableReason).toContain('参考图');
  expect(endpoints[2]?.unavailableReason).toContain('矢量图');
  expect(new Set(endpoints.map((entry) => entry.id)).size).toBe(3);
});

test('maps endpoint size controls onto the resolution or pixels vocabulary', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      id: modelId,
      endpoints: [
        {
          provider_name: 'Google AI Studio',
          provider_tag: 'google-ai-studio',
          supported_parameters: {
            aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
            resolution: { type: 'enum', values: ['1K', '2K', '4K'] },
          },
        },
        {
          provider_name: 'Seedream',
          provider_tag: 'seedream',
          supported_parameters: { resolution: { type: 'enum', values: ['1K', '1.5K', '2K'] } },
        },
        {
          provider_name: 'Flux',
          provider_tag: 'flux',
          supported_parameters: { resolution: { type: 'enum', values: ['768', '1K', '1.5K', '2K', '4K'] } },
        },
        {
          provider_name: 'Flash',
          provider_tag: 'flash',
          supported_parameters: { resolution: { type: 'enum', values: ['512', '1K', '2K', '4K'] } },
        },
        {
          provider_name: 'Pixel provider',
          provider_tag: 'pixels',
          supported_parameters: { size: { type: 'boolean' } },
        },
        {
          provider_name: 'Out of vocabulary',
          provider_tag: 'out-of-vocabulary',
          supported_parameters: { resolution: { type: 'enum', values: ['8K'] }, size: { type: 'boolean' } },
        },
        {
          provider_name: 'Quality only',
          provider_tag: 'quality-only',
          supported_parameters: { quality: { type: 'enum', values: ['high'] } },
        },
        {
          // An unexpected shape must not fail the whole catalog; presence is support.
          provider_name: 'Odd size',
          provider_tag: 'odd-size',
          supported_parameters: { size: { type: 'enum', values: ['2048x2048'] } },
        },
      ],
    }),
  );
  const endpoints = await listOpenRouterImageEndpoints(modelId);
  const capabilitiesOf = (tag: string) => endpoints.find((entry) => entry.providerTag === tag)?.capabilities;
  expect(capabilitiesOf('google-ai-studio')).toMatchObject({
    sizeControl: 'resolution',
    outputSizes: ['auto', '1K', '2K', '4K'],
  });
  expect(capabilitiesOf('seedream')).toMatchObject({
    sizeControl: 'resolution',
    outputSizes: ['auto', '1K', '1.5K', '2K'],
  });
  // Vocabulary order wins over upstream order, and '8K' is not ours to advertise.
  expect(capabilitiesOf('flux')).toMatchObject({
    sizeControl: 'resolution',
    outputSizes: ['auto', '768', '1K', '1.5K', '2K', '4K'],
  });
  expect(capabilitiesOf('flash')).toMatchObject({
    sizeControl: 'resolution',
    outputSizes: ['auto', '512', '1K', '2K', '4K'],
  });
  expect(capabilitiesOf('pixels')).toMatchObject({
    sizeControl: 'pixels',
    outputSizes: ['auto', '1K', '2K', '4K'],
  });
  // A resolution enum with no listed vocabulary value falls through to size support.
  expect(capabilitiesOf('out-of-vocabulary')).toMatchObject({
    sizeControl: 'pixels',
    outputSizes: ['auto', '1K', '2K', '4K'],
  });
  expect(capabilitiesOf('quality-only')).toMatchObject({ sizeControl: 'none', outputSizes: ['auto'] });
  expect(capabilitiesOf('odd-size')).toMatchObject({
    sizeControl: 'pixels',
    outputSizes: ['auto', '1K', '2K', '4K'],
  });
  // Every emitted capability object is a valid model definition.
  for (const entry of endpoints) {
    expect(() =>
      modelDefinitionSchema.parse({
        id: entry.id,
        name: 'Nano Banana',
        provider: 'openrouter',
        upstreamModel: modelId,
        providerTag: entry.providerTag,
        credentialRef: 'openrouter',
        capabilities: entry.capabilities,
      }),
    ).not.toThrow();
  }
});

test('rejects untrusted IDs, invalid metadata, oversized responses and upstream errors', async () => {
  const spy = vi.spyOn(globalThis, 'fetch');
  await expect(listOpenRouterImageEndpoints('../bad?key=secret')).rejects.toThrow('ID');
  await expect(listOpenRouterImageEndpoints('../bad')).rejects.toThrow('ID');
  expect(spy).not.toHaveBeenCalled();
  spy.mockResolvedValueOnce(Response.json({ data: [{ id: modelId }] }));
  await expect(listOpenRouterImageModels()).rejects.toThrow('格式');
  spy.mockResolvedValueOnce(Response.json({ id: 'wrong/model', endpoints: [] }));
  await expect(listOpenRouterImageEndpoints(modelId)).rejects.toThrow('格式');
  spy.mockResolvedValueOnce(new Response('{}', { headers: { 'content-length': String(9 * 1_048_576) } }));
  await expect(listOpenRouterImageModels()).rejects.toThrow('exceeds');
  spy.mockResolvedValueOnce(new Response('private upstream details', { status: 503 }));
  await expect(listOpenRouterImageModels()).rejects.toThrow('HTTP 503');
});
