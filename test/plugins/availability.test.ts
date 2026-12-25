import { afterEach, expect, test } from 'vitest';
import { publishPluginAvailability } from '../../src/adapters/local-monolith/runtime/plugin-availability.ts';
import type { RawConfig } from '../../src/platform/config/index.ts';
import type { HostKind } from '../../src/platform/im-host/identity.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { definePlugin, loadPlugins } from '../../src/plugins/plugin.ts';
import { seedRunningInvocation } from '../decision-gate/fixtures.ts';
import { seedPlaygroundRoom } from '../fixtures/playground-room.ts';
import { cleanupTaskRuntime, setup } from '../tasks/runtime-fixtures.ts';

afterEach(cleanupTaskRuntime);

const engine = { id: 'main', provider: 'tavily', api_key: { jar: 'tavily' } };

/** One running invocation in a Telegram chat and one in a Playground room. */
async function running() {
  const { store, conversationId, configStore } = await setup();
  const telegram = seedRunningInvocation(store, conversationId);
  const room = seedPlaygroundRoom(store).invocationId;
  const base = configStore.current().config;
  const aborts: { ids: readonly bigint[]; reason: string }[] = [];
  const publish = (plugins: Parameters<typeof publishPluginAvailability>[2], previous: RawConfig, next: RawConfig) =>
    publishPluginAvailability(
      store.orm,
      (ids, reason) => {
        aborts.push({ ids: [...ids].sort(), reason });
        return ids.length;
      },
      plugins,
      previous,
      next,
    );
  const search = (section: RawConfig['web_search']): RawConfig => ({ ...base, web_search: section }) as RawConfig;
  return { store, telegram, room, aborts, publish, search };
}

test('turning search off stops every running invocation, however it is turned off', async () => {
  const f = await running();
  const plugins = loadPlugins(BUILTIN_PLUGINS);
  const on = f.search({ engines: [engine] });
  const all = [f.telegram, f.room].sort();
  for (const off of [{ enabled: false, engines: [engine] }, { engines: [{ ...engine, enabled: false }] }, undefined]) {
    f.aborts.length = 0;
    expect(f.publish(plugins, on, f.search(off))).toEqual([
      { pluginId: 'web-search', reason: 'web_search_disabled', stoppedInvocations: 2 },
    ]);
    expect(f.aborts).toEqual([{ ids: all, reason: 'web_search_disabled' }]);
  }
});

test('a publish that takes no plugin away stops nothing', async () => {
  const f = await running();
  const plugins = loadPlugins(BUILTIN_PLUGINS);
  const on = f.search({ engines: [engine] });
  const off = f.search({ enabled: false, engines: [engine] });
  expect(f.publish(plugins, off, on)).toEqual([]);
  expect(f.publish(plugins, off, off)).toEqual([]);
  expect(f.publish(plugins, on, f.search({ engines: [{ ...engine, note: 'changed' }] }))).toEqual([]);
  expect(f.aborts).toEqual([]);
});

test('only the hosts a plugin runs on lose their invocations', async () => {
  const f = await running();
  const plugin = (id: string, hosts: readonly HostKind[]) =>
    definePlugin({ id, hosts, available: (config) => config.web_search !== undefined });
  const plugins = loadPlugins([plugin('chat-only', ['telegram']), plugin('discord-only', ['discord'])]);
  expect(f.publish(plugins, f.search({ engines: [] }), f.search(undefined))).toEqual([
    { pluginId: 'chat-only', reason: 'chat_only_disabled', stoppedInvocations: 1 },
    { pluginId: 'discord-only', reason: 'discord_only_disabled', stoppedInvocations: 0 },
  ]);
  // Nothing runs on Discord, so nothing is signalled there.
  expect(f.aborts).toEqual([{ ids: [f.telegram], reason: 'chat_only_disabled' }]);
});
