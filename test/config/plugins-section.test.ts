import { expect, test } from 'vitest';
import { diffConfig } from '../../src/platform/config/diff.ts';
import { collectSecretReferences } from '../../src/platform/keychain.ts';
import type { FixtureConfig } from '../helpers.ts';
import { loadBoth, paths } from './diff-fixtures.ts';

const withPlugins =
  (plugins: Record<string, object>) =>
  (config: FixtureConfig): void => {
    Object.assign(config, { plugins });
  };

test('settings of a plugin that no longer exists load and are left alone', async () => {
  const { active } = await loadBoth(withPlugins({ removed: { anything: [1, { nested: true }] } }));
  expect(active.config.plugins).toEqual({ removed: { anything: [1, { nested: true }] } });
});

test('a plugin entry is hot, whether it changes, appears or goes away', async () => {
  const { active, file } = await loadBoth(
    withPlugins({ worker: { limit: 1, model: 'a' }, old: {} }),
    withPlugins({ worker: { limit: 2, model: 'a' }, fresh: { on: true } }),
  );
  const diff = diffConfig({ file: active.fileConfig, raw: active.config }, { file: file.fileConfig, raw: file.config });
  expect(paths(diff.changes, 'hot')).toEqual(['plugins.fresh', 'plugins.old', 'plugins.worker.limit']);
  expect(paths(diff.changes, 'restart')).toEqual([]);
  expect(diff.candidate.raw.plugins).toEqual({ worker: { limit: 2, model: 'a' }, fresh: { on: true } });
});

test('the keychain page sees the secrets a plugin entry refers to', async () => {
  const { active } = await loadBoth(withPlugins({ worker: { token: { jar: 'sandbox' } } }));
  expect(collectSecretReferences(active.config).jars.get('sandbox')).toEqual(['plugins.worker.token']);
});
