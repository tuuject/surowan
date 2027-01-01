import type { AgentPromptAsset } from '@surowan/image-service';
import Type from 'typebox';
import { expect, test, vi } from 'vitest';
import { createReplayTools } from '../../src/orchestration/replay/tools.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import { emptySystemResources } from '../../src/platform/system-resources.ts';
import { AlarmInputSchema, ListAlarmInputSchema } from '../../src/plugins/alarm/alarm.ts';
import alarm from '../../src/plugins/alarm/index.ts';
import { simulateImageTools } from '../../src/plugins/image/replay.ts';
import { type AgentPlugin, definePlugin, loadPlugins } from '../../src/plugins/plugin.ts';
import { simulated } from '../../src/plugins/replay.ts';
import { callCapability, definition, envelopeOf, replayInput } from '../replay/tools-fixtures.ts';

const config = {} as RawConfig;
const NoteInputSchema = Type.Object({ text: Type.String() }, { additionalProperties: false });

const notes = definePlugin({
  id: 'notes',
  hosts: ['telegram'],
  simulate: () => {
    const kept: string[] = [];
    return {
      note: simulated(NoteInputSchema, ({ text }) => {
        kept.push(text);
        return { text: kept.join(','), details: {} };
      }),
    };
  },
});

function replayOf(
  plugins: readonly AgentPlugin[],
  capabilities: Parameters<typeof replayInput>[0]['capabilities'] = [],
) {
  const names = new Set(capabilities.map((entry) => entry.name));
  return createReplayTools(replayInput({ tools: [definition('execute')], capabilities }), emptySystemResources(), {
    simulations: loadPlugins(plugins).simulate(config, names),
  });
}

test('a scene calls the simulation of a plugin the replay has never heard of', async () => {
  const replay = replayOf([notes], [definition('note', NoteInputSchema), definition('publish_note')]);
  expect(envelopeOf(await callCapability(replay, 'c1', 'note', { text: 'a' })).text).toBe('a');
  expect(envelopeOf(await callCapability(replay, 'c2', 'note', { text: 'b' })).text).toBe('a,b');
  // The same plugin's other tool has no simulation, so nothing answers it.
  await expect(callCapability(replay, 'c3', 'publish_note', {})).rejects.toThrow(
    'replay blocks capability publish_note',
  );
  // A simulation does not put its tool into the scene; only the registry does.
  await expect(callCapability(replayOf([notes]), 'c4', 'note', { text: 'a' })).rejects.toThrow(
    'execute has no capability named note',
  );
  expect(replay.dispatches.map(({ capability, mode }) => [capability, mode])).toEqual([
    ['note', 'synthetic'],
    ['note', 'synthetic'],
    ['publish_note', 'blocked'],
  ]);
});

test('a simulation only sees input its own schema accepts', async () => {
  // A registry whose definition is looser than the plugin's schema.
  const loose = definition('note', Type.Object({}, { additionalProperties: true }));
  await expect(callCapability(replayOf([notes], [loose]), 'c1', 'note', { text: 1 })).rejects.toThrow(
    'note input does not match the tool schema',
  );
});

test('every replay starts without the alarms of the one before', async () => {
  const plugins = loadPlugins([alarm]);
  const run = () =>
    createReplayTools(
      replayInput({
        tools: [definition('execute')],
        capabilities: [definition('alarm', AlarmInputSchema), definition('list_alarm', ListAlarmInputSchema)],
      }),
      emptySystemResources(),
      { simulations: plugins.simulate(config, new Set(['alarm', 'list_alarm'])) },
    );
  const first = run();
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const [sooner, later] = [inDays(1), inDays(2)];
  for (const [index, datetime] of [later, sooner, later].entries()) {
    await callCapability(first, `a${index}`, 'alarm', { target_user_id: '42', summary: `task ${index}`, datetime });
  }
  const listed = JSON.parse(envelopeOf(await callCapability(first, 'l1', 'list_alarm', {})).text) as {
    items: { id: string }[];
  };
  // By time, then by id.
  expect(listed.items.map(({ id }) => id)).toEqual(['2', '1', '3']);
  expect(envelopeOf(await callCapability(run(), 'l2', 'list_alarm', {})).text).toBe('{"items":[],"recurring":[]}');
});

test('the prompt library, with its full texts, is read only for a scene that can search it', () => {
  const agentPromptLibrary = vi.fn((): readonly AgentPromptAsset[] => []);
  const simulate = simulateImageTools({ agentAssetLibrary: () => [], agentPromptLibrary });
  simulate({ config, tools: new Set(['search_image_assets']) });
  expect(agentPromptLibrary).not.toHaveBeenCalled();
  simulate({ config, tools: new Set(['search_prompt_assets']) });
  expect(agentPromptLibrary).toHaveBeenCalledTimes(1);
});

test('two plugins cannot simulate the same tool', () => {
  const twin = definePlugin({ ...notes, id: 'twin' });
  expect(() => loadPlugins([notes, twin]).simulate(config, new Set())).toThrow('Plugin twin simulates note');
});
