/** `pause_by_members` in the file: which chats may carry it, and that changing it never needs a restart. */
import { parse } from 'jsonc-parser';
import { expect, test } from 'vitest';
import { configurationView } from '../../src/ingress/admin/config-inspection.ts';
import { diffConfig } from '../../src/platform/config/diff.ts';
import { validateFileConfig } from '../../src/platform/config/validate.ts';
import { type FixtureConfig, testConfigJsonc } from '../helpers.ts';
import { loadBoth, paths } from './diff-fixtures.ts';

const GROUP = -1001234567890;
const CHANNEL = '1122334455667788990';

/** A configuration with one Telegram chat and one Discord channel, each carrying the given value. */
function write(config: FixtureConfig, id: number, value: unknown): void {
  const field = value === undefined ? {} : { pause_by_members: value };
  config.telegram.chats = [{ id, ...field } as FixtureConfig['telegram']['chats'][number]];
  (config as unknown as { discord: unknown }).discord = {
    process_bot_messages: false,
    bucket_window_seconds: 15,
    chats: [{ id: CHANNEL, ...field }],
  };
}

function file(id: number, value: unknown): unknown {
  const config = parse(testConfigJsonc('/tmp/surowan-member-pause-test')) as FixtureConfig;
  write(config, id, value);
  return config;
}

test('groups and channels accept a boolean, nothing else', () => {
  for (const value of [true, false, undefined]) {
    expect(() => validateFileConfig(file(GROUP, value)), String(value)).not.toThrow();
  }
  for (const value of ['yes', 1, null]) {
    expect(() => validateFileConfig(file(GROUP, value)), String(value)).toThrow(/Invalid config/);
  }
});

test('a private chat cannot carry it, whatever its value', () => {
  for (const value of [true, false]) {
    expect(() => validateFileConfig(file(123456789, value))).toThrow(
      'Chat 123456789 is a private chat and cannot configure pause_by_members',
    );
  }
});

test('opening and closing /pause are hot on both hosts', async () => {
  const changed = [`discord.chats[${CHANNEL}].pause_by_members`, `telegram.chats[${GROUP}].pause_by_members`];
  for (const [before, after] of [
    [undefined, true],
    [true, undefined],
    [true, false],
  ]) {
    const { active, file: next } = await loadBoth(
      (config) => write(config, GROUP, before),
      (config) => write(config, GROUP, after),
    );
    const diff = diffConfig(
      { file: active.fileConfig, raw: active.config },
      { file: next.fileConfig, raw: next.config },
    );
    expect([...paths(diff.changes, 'hot')].sort()).toEqual(changed);
    expect(paths(diff.changes, 'restart')).toEqual([]);
    expect(diff.candidate.file.telegram?.chats[0]?.pause_by_members).toBe(after);
    expect(diff.candidate.file.discord?.chats[0]?.pause_by_members).toBe(after);
  }
});

test('the configuration projection shows it for both hosts', async () => {
  const { active } = await loadBoth(
    (config) => write(config, GROUP, true),
    () => undefined,
  );
  const view = configurationView(active.config);
  expect(view.telegram.chats[0]).toMatchObject({ id: String(GROUP), pause_by_members: true });
  expect(view.discord?.chats[0]).toMatchObject({ id: CHANNEL, pause_by_members: true });
});
