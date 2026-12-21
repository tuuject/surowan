import { expect, test } from 'vitest';
import { diffConfig } from '../../src/platform/config/diff.ts';
import { classify } from '../../src/platform/config/diff-merge.ts';
import { loadBoth, paths } from './diff-fixtures.ts';

test('direct classification treats every chat language path as hot', () => {
  expect(classify('telegram.chats[123456789].language')).toBe('hot');
  expect(classify('telegram.chats[-1001234567890].language')).toBe('hot');
  expect(classify('discord.chats[1122334455667788990].language')).toBe('hot');
});

test('diffConfig classifies language edits, additions and clears as hot', async () => {
  const { active, file } = await loadBoth(
    (config) => {
      config.telegram.chats[0]!.language = 'en-US';
    },
    (config) => {
      config.telegram.chats[0]!.language = 'ja';
    },
  );
  const edited = diffConfig(
    { file: active.fileConfig, raw: active.config },
    { file: file.fileConfig, raw: file.config },
  );
  expect(paths(edited.changes, 'hot')).toEqual(['telegram.chats[123456789].language']);
  expect(paths(edited.changes, 'restart')).toEqual([]);
  expect(edited.candidate.file.telegram?.chats[0]?.language).toBe('ja');

  const clearedPath = await loadBoth(
    (config) => {
      config.telegram.chats[0]!.language = 'fr';
    },
    (config) => {
      delete config.telegram.chats[0]!.language;
    },
  );
  const cleared = diffConfig(
    { file: clearedPath.active.fileConfig, raw: clearedPath.active.config },
    { file: clearedPath.file.fileConfig, raw: clearedPath.file.config },
  );
  expect(paths(cleared.changes, 'hot')).toEqual(['telegram.chats[123456789].language']);
  expect(paths(cleared.changes, 'restart')).toEqual([]);
  expect(cleared.candidate.file.telegram?.chats[0]?.language).toBeUndefined();

  const addedPath = await loadBoth(
    () => undefined,
    (config) => {
      config.telegram.chats[0]!.language = 'es';
    },
  );
  const added = diffConfig(
    { file: addedPath.active.fileConfig, raw: addedPath.active.config },
    { file: addedPath.file.fileConfig, raw: addedPath.file.config },
  );
  expect(paths(added.changes, 'hot')).toEqual(['telegram.chats[123456789].language']);
  expect(paths(added.changes, 'restart')).toEqual([]);
  expect(added.candidate.file.telegram?.chats[0]?.language).toBe('es');
});
