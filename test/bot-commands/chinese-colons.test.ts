import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const CATALOGS = ['zhCN.ts', 'zhHK.ts', 'zhTW.ts'] as const;
const CATALOG_ROOT = join(import.meta.dirname, '../../src/orchestration/bot-commands/messages');

/** Half-width colons immediately after Chinese prose or a closing CJK bracket. */
const CHINESE_HALF_WIDTH_COLON = /(?:[\p{Script=Han}）】」》])[ \t]*:/gu;

function findOffendingColons(source: string): readonly string[] {
  return [...source.matchAll(CHINESE_HALF_WIDTH_COLON)].map((match) => {
    const before = source.slice(0, match.index).split('\n');
    return `${before.length}:${before.at(-1)}${match[0]}`;
  });
}

test('Chinese command catalogs use full-width colons as Chinese punctuation', () => {
  for (const name of CATALOGS) {
    const source = readFileSync(join(CATALOG_ROOT, name), 'utf8');
    expect(findOffendingColons(source), name).toEqual([]);
  }
});

test('the colon guard catches prose and bracket cases while allowing technical colons', () => {
  expect(findOffendingColons("const message = '本群模型: 示例';")).not.toEqual([]);
  expect(findOffendingColons('const message = `可用模型（第 1 页）:`;')).not.toEqual([]);
  expect(findOffendingColons("const message = '可选: 高';")).not.toEqual([]);

  // Times, URLs and technical tokens use ASCII colons and are not Chinese punctuation.
  expect(
    findOffendingColons("const sample = '时间 24:00，地址 https://example.test/docs，标识 provider:model';"),
  ).toEqual([]);
  expect(findOffendingColons("const message = '本群模型：示例，可用模型（第 1 页）：';")).toEqual([]);
});
