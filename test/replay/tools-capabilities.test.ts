import { expect, test } from 'vitest';
import { AddMemoInputSchema, DeleteMemoInputSchema } from '../../src/context/memo-pad/index.ts';
import { createReplayTools } from '../../src/orchestration/replay/tools.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import { emptySystemResources } from '../../src/platform/system-resources.ts';
import { AlarmInputSchema, DeleteAlarmInputSchema, ListAlarmInputSchema } from '../../src/plugins/alarm/alarm.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { ListImageModelsInputSchema } from '../../src/plugins/image/image.ts';
import { loadPlugins } from '../../src/plugins/plugin.ts';
import { callCapability, definition, envelopeOf, replayInput } from './tools-fixtures.ts';

/** One configured model; `credentialRef` must never reach a scene. */
function imageModel(id: string, description?: string) {
  return {
    id,
    name: id.toUpperCase(),
    provider: 'openrouter',
    upstreamModel: `org/${id}`,
    credentialRef: 'openrouter',
    providerTag: 'image',
    capabilities: {
      imageInput: false,
      maxInputImages: 0,
      maxOutputs: 4,
      aspectRatios: ['1:1', '16:9'],
      resolutionClasses: ['auto', 'medium'],
    },
    ...(description === undefined ? {} : { description }),
  };
}

/** The built-in plugins' simulations, under a configuration with these image models. */
function simulations(models: readonly ReturnType<typeof imageModel>[] = []) {
  return loadPlugins(BUILTIN_PLUGINS).simulate({ image: { models } } as unknown as RawConfig, new Set());
}

test('memory capabilities use an in-memory map without a store', async () => {
  const replay = createReplayTools(
    replayInput({
      tools: [definition('execute')],
      capabilities: [definition('add_memo', AddMemoInputSchema), definition('delete_memo', DeleteMemoInputSchema)],
    }),
    emptySystemResources(),
  );
  const added = envelopeOf(
    await callCapability(replay, 'exec-1', 'add_memo', { summary: 'owner likes cats', detail: 'owner likes cats' }),
  );
  const id = /^Saved (mem_[a-f0-9]{32}); it does not expire$/.exec(added.text)?.[1];
  if (id === undefined) {
    throw new Error(`Unexpected add_memo result: ${added.text}`);
  }
  expect(envelopeOf(await callCapability(replay, 'exec-2', 'delete_memo', { id }))).toEqual({
    text: `Memory ${id} deleted`,
  });
  expect(envelopeOf(await callCapability(replay, 'exec-3', 'delete_memo', { id }))).toEqual({
    text: `Memory ${id} was already gone`,
  });
  await expect(callCapability(replay, 'exec-4', 'add_memo', {})).rejects.toThrow(
    'execute.call input does not match the schema of add_memo',
  );
  expect(replay.dispatches).toEqual([
    { tool_call_id: 'exec-1', tool_name: 'execute', mode: 'synthetic', capability: 'add_memo' },
    { tool_call_id: 'exec-2', tool_name: 'execute', mode: 'synthetic', capability: 'delete_memo' },
    { tool_call_id: 'exec-3', tool_name: 'execute', mode: 'synthetic', capability: 'delete_memo' },
    { tool_call_id: 'exec-4', tool_name: 'execute', mode: 'synthetic', capability: 'add_memo' },
  ]);
});

test('alarm capabilities schedule, list, and delete in memory and start unseeded', async () => {
  const replay = createReplayTools(
    replayInput({
      tools: [definition('execute')],
      capabilities: [
        definition('alarm', AlarmInputSchema),
        definition('list_alarm', ListAlarmInputSchema),
        definition('delete_alarm', DeleteAlarmInputSchema),
      ],
    }),
    emptySystemResources(),
    { simulations: simulations() },
  );
  const unseeded = envelopeOf(await callCapability(replay, 'alarm-list-1', 'list_alarm', {}));
  expect(JSON.parse(unseeded.text)).toEqual({ items: [], recurring: [] });
  // A year ahead of the real clock, whole seconds: a literal future date would
  // turn into a past one and start failing on its own.
  const scheduledAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 365 * 24 * 60 * 60 * 1000).toISOString();
  const created = envelopeOf(
    await callCapability(replay, 'alarm-1', 'alarm', {
      target_user_id: '42',
      summary: 'check the oven',
      datetime: scheduledAt.replace('.000Z', 'Z'),
    }),
  );
  expect(created.text).toBe(`Scheduled alarm 1 for ${scheduledAt}`);
  const listed = envelopeOf(await callCapability(replay, 'alarm-list-2', 'list_alarm', {}));
  expect(JSON.parse(listed.text)).toEqual({
    items: [{ id: '1', scheduled_at: scheduledAt, summary: 'check the oven' }],
    recurring: [],
  });
  expect(envelopeOf(await callCapability(replay, 'alarm-3', 'delete_alarm', { id: '1' }))).toEqual({
    text: 'Cancelled alarm 1',
  });
  await expect(callCapability(replay, 'alarm-4', 'delete_alarm', { id: '1' })).rejects.toThrow(
    'execute.call delete_alarm failed: alarm not found',
  );
});

test('list_image_models pages the configured directory with descriptions and no credentials', async () => {
  const configured = [
    imageModel('line-art', 'clean line art, good for stickers'),
    imageModel('anime', 'anime style'),
    imageModel('photo'),
    imageModel('pixel'),
    imageModel('ink'),
  ];
  const models = configured.map(({ credentialRef: _credentialRef, ...model }) => model);
  const replay = createReplayTools(
    replayInput({
      tools: [definition('execute')],
      capabilities: [definition('list_image_models', ListImageModelsInputSchema)],
    }),
    emptySystemResources(),
    { simulations: simulations(configured) },
  );
  const first = envelopeOf(await callCapability(replay, 'models-1', 'list_image_models', {}));
  expect(JSON.parse(first.text)).toEqual({ models: models.slice(0, 4), total: 5, next_offset: 4 });
  expect(first.text).toContain('clean line art, good for stickers');
  // The directory is credential-free by contract; the serialized page must never
  // mention credentials, and nothing here can submit a generation or touch the bridge.
  expect(first.text).not.toMatch(/credential/i);
  const second = envelopeOf(await callCapability(replay, 'models-2', 'list_image_models', { offset: 4 }));
  expect(JSON.parse(second.text)).toEqual({ models: models.slice(4), total: 5, next_offset: null });
  await expect(callCapability(replay, 'models-3', 'list_image_models', { offset: 101 })).rejects.toThrow(
    'execute.call input does not match the schema of list_image_models',
  );
  await expect(callCapability(replay, 'models-4', 'list_image_models', { offset: -1 })).rejects.toThrow(
    'execute.call input does not match the schema of list_image_models',
  );
  expect(replay.outputs).toEqual([]);
  expect(replay.dispatches).toEqual([
    { tool_call_id: 'models-1', tool_name: 'execute', mode: 'synthetic', capability: 'list_image_models' },
    { tool_call_id: 'models-2', tool_name: 'execute', mode: 'synthetic', capability: 'list_image_models' },
    { tool_call_id: 'models-3', tool_name: 'execute', mode: 'synthetic', capability: 'list_image_models' },
    { tool_call_id: 'models-4', tool_name: 'execute', mode: 'synthetic', capability: 'list_image_models' },
  ]);
});

test('list_image_models without a catalog is an explicit empty page and stays blocked when unregistered', async () => {
  const replay = createReplayTools(
    replayInput({
      tools: [definition('execute')],
      capabilities: [definition('list_image_models', ListImageModelsInputSchema)],
    }),
    emptySystemResources(),
    { simulations: simulations() },
  );
  const empty = envelopeOf(await callCapability(replay, 'models-1', 'list_image_models', {}));
  expect(JSON.parse(empty.text)).toEqual({ models: [], total: 0, next_offset: null });
  expect(replay.dispatches).toEqual([
    { tool_call_id: 'models-1', tool_name: 'execute', mode: 'synthetic', capability: 'list_image_models' },
  ]);
  // A registry that never listed the capability still refuses it: the current
  // registry is the only source of truth for what a scene may call.
  const without = createReplayTools(
    replayInput({ tools: [definition('execute')], capabilities: [] }),
    emptySystemResources(),
    { simulations: simulations() },
  );
  await expect(callCapability(without, 'models-2', 'list_image_models', {})).rejects.toThrow(
    'execute has no capability named list_image_models',
  );
  expect(without.dispatches).toEqual([
    { tool_call_id: 'models-2', tool_name: 'execute', mode: 'blocked', capability: 'list_image_models' },
  ]);
});
