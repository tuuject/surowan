import { expect, test } from 'vitest';
import { diffConfig } from '../../src/platform/config/diff.ts';
import { loadBoth, paths } from './diff-fixtures.ts';

test('a Discord channel language change is hot', async () => {
  const { active, file } = await loadBoth(
    (config) => {
      (config as unknown as { discord: unknown }).discord = {
        process_bot_messages: false,
        bucket_window_seconds: 15,
        chats: [{ id: '1122334455667788990', language: 'zh-CN' }],
      };
    },
    (config) => {
      (config as unknown as { discord: unknown }).discord = {
        process_bot_messages: false,
        bucket_window_seconds: 15,
        chats: [{ id: '1122334455667788990', language: 'fr' }],
      };
    },
  );
  const diff = diffConfig({ file: active.fileConfig, raw: active.config }, { file: file.fileConfig, raw: file.config });
  expect(paths(diff.changes, 'hot')).toEqual(['discord.chats[1122334455667788990].language']);
  expect(paths(diff.changes, 'restart')).toEqual([]);
  expect((diff.candidate.file.discord?.chats[0] as { language?: string } | undefined)?.language).toBe('fr');
});
