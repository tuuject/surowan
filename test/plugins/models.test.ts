import { Agent } from '@earendil-works/pi-agent-core';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterEach, expect, test } from 'vitest';
import { SecretStore } from '../../src/platform/secrets.ts';
import { createPluginModels } from '../../src/plugins/models.ts';
import { fauxRegistry } from '../helpers.ts';
import { cleanupTaskRuntime, setup } from '../tasks/runtime-fixtures.ts';

afterEach(cleanupTaskRuntime);

async function pluginModels() {
  const f = await setup();
  const faux = fauxProvider({
    provider: 'agent',
    models: [
      {
        id: 'agent-model',
        input: ['text'],
        contextWindow: 200_000,
        maxTokens: 32_768,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  f.configStore.publish({ ...f.configStore.current(), ...fauxRegistry(faux) });
  const secrets = new SecretStore();
  const calls = () =>
    f.store.db
      .prepare<[], Record<string, unknown>>(
        'SELECT role, provider, model, state, error_code, error_detail, invocation_id FROM model_calls ORDER BY id',
      )
      .all();
  const charges = () => f.store.db.prepare('SELECT source, role, provider, model FROM cost_entries').all();
  return {
    ...f,
    faux,
    secrets,
    calls,
    charges,
    models: createPluginModels({ orm: f.store.orm, configStore: f.configStore, secrets }),
  };
}

const USER = { role: 'user' as const, content: 'go', timestamp: 0 };

test('a plugin runs its own pi agent on the configured provider, audited and billed', async () => {
  const f = await pluginModels();
  f.faux.setResponses([fauxAssistantMessage('done')]);
  expect(f.models.list().map((entry) => `${entry.provider}/${entry.model}`)).toContain('agent/agent-model');
  const model = f.models.get('agent', 'agent-model')!;
  const agent = new Agent({ initialState: { model, systemPrompt: 'work' }, streamFn: f.models.stream });
  await agent.prompt('go');
  expect(agent.state.messages.at(-1)).toMatchObject({ role: 'assistant', stopReason: 'stop' });
  await expect.poll(f.calls).toEqual([
    {
      role: 'tool',
      provider: 'agent',
      model: 'agent-model',
      state: 'success',
      error_code: null,
      error_detail: null,
      invocation_id: null,
    },
  ]);
  expect(f.charges()).toEqual([{ source: 'model_call', role: 'tool', provider: 'agent', model: 'agent-model' }]);
});

test('the model a plugin sees carries no address and no headers', async () => {
  const f = await pluginModels();
  const registered = f.faux.getModel();
  Object.assign(registered, { headers: { authorization: 'Bearer secret' }, baseUrl: 'https://relay.test/?key=secret' });
  expect(JSON.stringify(f.models.get('agent', 'agent-model'))).not.toContain('secret');
  expect(f.models.get('agent', 'missing')).toBeUndefined();
});

test('a failed call is audited with a redacted error', async () => {
  const f = await pluginModels();
  f.secrets.remember('upstream-secret-value');
  f.faux.setResponses([
    fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'denied for upstream-secret-value' }),
  ]);
  const result = await f.models.stream(f.models.get('agent', 'agent-model')!, { messages: [USER] }).result();
  expect(result.stopReason).toBe('error');
  await expect.poll(f.calls).toEqual([expect.objectContaining({ state: 'error', error_code: 'plugin_model_error' })]);
  expect(JSON.stringify(f.calls())).not.toContain('upstream-secret-value');
});

test('a model removed by a reload is refused without a call', async () => {
  const f = await pluginModels();
  const model = f.models.get('agent', 'agent-model')!;
  const gone = await f.models.stream({ ...model, id: 'removed' }, { messages: [USER] }).result();
  expect(gone).toMatchObject({ stopReason: 'error', errorMessage: 'Model agent/removed is not configured' });
  expect(f.calls()).toEqual([]);
});
