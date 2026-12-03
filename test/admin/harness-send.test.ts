import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

import { loadConfig } from '../../src/adapters/local-monolith/config/index.ts';
import type { HarnessSettings } from '../../apps/admin-next/src/lib/api/config.ts';
import { harnessFixture as fixture } from './harness-fixtures.ts';

// Harness writes of the send-behaviour group: the empty-text strategy and its
// fallback list, the end_invocation switch, and deprecated send flags.

test('the empty-text strategy and fallback list are written, hot-applied and compared by content', async () => {
  const f = await fixture();
  const response = await f.update(
    { send_empty_text_strategy: 'random_text', send_empty_text_fallback_texts: ['嗯', '……'] },
    (await f.view()).revision,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings & { apply: { applied: string[] } };
  expect(body.apply.applied).toEqual(
    expect.arrayContaining(['agent.send_empty_text_strategy', 'agent.send_empty_text_fallback_texts']),
  );
  expect(body.active).toEqual(body.saved);
  expect(body.saved).toMatchObject({
    send_empty_text_strategy: 'random_text',
    send_empty_text_fallback_texts: ['嗯', '……'],
  });
  const active = f.configStore.current().config.agent;
  expect(active.send_empty_text_strategy).toBe('random_text');
  expect(active.send_empty_text_fallback_texts).toEqual(['嗯', '……']);
  expect((await loadConfig(f.path)).fileConfig.agent?.send_empty_text_strategy).toBe('random_text');
  expect((await loadConfig(f.path)).fileConfig.agent?.send_empty_text_fallback_texts).toEqual(['嗯', '……']);

  // An equal list read back from the client is a different array, not a change.
  const before = await readFile(f.path, 'utf8');
  const same = await f.update({ send_empty_text_fallback_texts: ['嗯', '……'] }, body.revision);
  expect(same.status).toBe(200);
  expect(await same.json()).toMatchObject({ revision: body.revision, apply: { applied: [] } });
  expect(await readFile(f.path, 'utf8')).toBe(before);

  // null removes the list again, back to the default.
  const reset = await f.update({ send_empty_text_fallback_texts: null }, body.revision);
  expect(((await reset.json()) as HarnessSettings).saved.send_empty_text_fallback_texts).toEqual(['……']);
  expect(Object.hasOwn((await loadConfig(f.path)).fileConfig.agent ?? {}, 'send_empty_text_fallback_texts')).toBe(
    false,
  );
});

test('the empty-text strategy round-trips, and resetting to the default removes the field', async () => {
  const f = await fixture();
  const initial = await f.view();
  expect(initial.saved.send_empty_text_strategy).toBe('reject');

  const response = await f.update({ send_empty_text_strategy: 'silent_success' }, initial.revision);
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings;
  expect(body.saved.send_empty_text_strategy).toBe('silent_success');
  expect(f.configStore.current().config.agent.send_empty_text_strategy).toBe('silent_success');
  expect((await loadConfig(f.path)).fileConfig.agent?.send_empty_text_strategy).toBe('silent_success');

  // Switching back to the default removes the explicit strategy.
  const reset = await f.update({ send_empty_text_strategy: 'reject' }, body.revision);
  expect(((await reset.json()) as HarnessSettings).saved.send_empty_text_strategy).toBe('reject');
  expect(Object.hasOwn((await loadConfig(f.path)).fileConfig.agent ?? {}, 'send_empty_text_strategy')).toBe(false);
});

test('the end_invocation switch is off by default, hot-applies, and null removes it again', async () => {
  const f = await fixture();
  const initial = await f.view();
  expect(initial.saved.end_invocation_enabled).toBe(false);
  expect(initial.active.end_invocation_enabled).toBe(false);

  const response = await f.update({ end_invocation_enabled: true }, initial.revision);
  expect(response.status).toBe(200);
  const body = (await response.json()) as HarnessSettings & {
    apply: { applied: string[]; restart_required: string[] };
  };
  expect(body.apply.applied).toContain('agent.end_invocation_enabled');
  expect(body.apply.restart_required).toEqual([]);
  expect(body.saved.end_invocation_enabled).toBe(true);
  expect(body.active.end_invocation_enabled).toBe(true);
  expect(f.configStore.current().config.agent.end_invocation_enabled).toBe(true);
  expect((await loadConfig(f.path)).fileConfig.agent?.end_invocation_enabled).toBe(true);

  const reset = await f.update({ end_invocation_enabled: null }, body.revision);
  expect(reset.status).toBe(200);
  expect(((await reset.json()) as HarnessSettings).active.end_invocation_enabled).toBe(false);
  expect(f.configStore.current().config.agent.end_invocation_enabled).toBeUndefined();
  expect(Object.hasOwn((await loadConfig(f.path)).fileConfig.agent ?? {}, 'end_invocation_enabled')).toBe(false);
});

test('saving an unchanged explicit reject strategy writes nothing and survives other edits', async () => {
  const f = await fixture((config) => {
    config.agent!.send_empty_text_strategy = 'reject';
  });
  const before = await readFile(f.path, 'utf8');
  const { revision } = await f.view();

  // `reject` is already the value the file pins: saving it again is a no-op,
  // not a request to delete the key.
  const same = await f.update({ send_empty_text_strategy: 'reject' }, revision);
  expect(same.status).toBe(200);
  expect(await same.json()).toMatchObject({ revision, apply: { applied: [] } });
  expect(await readFile(f.path, 'utf8')).toBe(before);

  // A page save that carries the unchanged strategy alongside a real change
  // keeps the key in the file.
  const next = await f.update({ send_empty_text_strategy: 'reject', send_nudge_enabled: false }, revision);
  expect(next.status).toBe(200);
  expect((await loadConfig(f.path)).fileConfig.agent?.send_empty_text_strategy).toBe('reject');
});

test('a harness save keeps a deprecated flag in the file and writes no unchosen strategy', async () => {
  const f = await fixture((config) => {
    (config.agent as Record<string, unknown>).send_empty_text_fallback_enabled = true;
  });
  const { revision, saved } = await f.view();
  // The deprecated field never reaches the page's values at all.
  expect(Object.hasOwn(saved, 'send_empty_text_fallback_enabled')).toBe(false);

  const response = await f.update({ send_nudge_enabled: false }, revision);
  expect(response.status).toBe(200);
  const file = (await loadConfig(f.path)).fileConfig.agent;
  // The deprecated key survives the targeted edit; no strategy is invented.
  expect(file?.send_empty_text_fallback_enabled).toBe(true);
  expect(Object.hasOwn(file ?? {}, 'send_empty_text_strategy')).toBe(false);
  // And it stays inert: the resolved runtime config never carries it.
  const active = f.configStore.current().config;
  expect(active.agent.send_empty_text_strategy).toBe('reject');
  expect(Object.hasOwn(active.agent, 'send_empty_text_fallback_enabled')).toBe(false);
  expect(active.deprecated_fields).toEqual(['agent.send_empty_text_fallback_enabled']);
});
