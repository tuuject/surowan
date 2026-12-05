/**
 * The Discord SDK boundary test: `@discordjs/ws`, `@discordjs/rest` and
 * `discord-api-types` are Discord's own SDK, so only the Discord edge may
 * import them. Any `from '<package>'`, `from '<package>/<path>'`, bare
 * `import '<package>'`, dynamic `import('<package>')` or `require('<package>')`
 * outside the allowlist fails this file, keeping the neutral intake path, the
 * platform contracts and the composition root free of transport types. The
 * whole `@discordjs/` scope and the umbrella `discord.js` package count too, so
 * a convenient shortcut cannot slip a second SDK in.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, test } from 'vitest';

const SRC_ROOT = join(import.meta.dirname, '..', '..', 'src');

/**
 * Every path allowed to name a Discord SDK package, with the reason it stays. A
 * prefix entry (trailing `/`) covers a whole directory; keep this list as
 * short as the real boundaries allow.
 */
const ALLOWLIST: Readonly<Record<string, string>> = {
  'adapters/local-monolith/discord/': 'the Discord adapter owns the REST client, the Gateway session and their types',
  'ingress/discord-ingestion/': 'Discord intake reads the Gateway message and interaction payloads',
};

/** `dir/` or an exact file path. */
function isAllowlisted(path: string): boolean {
  for (const entry of Object.keys(ALLOWLIST)) {
    if (entry.endsWith('/') ? path.startsWith(entry) : path === entry) {
      return true;
    }
  }
  return false;
}

/**
 * One Discord SDK package specifier reached through an import or a require:
 * static `from '<spec>'` covers `import type` and re-exports, `import '<spec>'`
 * is the side-effect form, `import('<spec>')` and `require('<spec>')` the
 * dynamic ones. The keyword must not be a member (`x.from`) or a suffix of a
 * longer identifier, and the specifier must be exactly a package or a path
 * inside it — `'discord-api-types-x'` is not the SDK.
 */
const SPECIFIER = String.raw`(?:@discordjs\/[\w.-]+|discord-api-types|discord\.js)(?:\/[^'"\x60\s]*)?`;
const DISCORD_SDK_IMPORT = new RegExp(
  String.raw`(?<![\w$.])(?:from\s*['"\x60]${SPECIFIER}['"\x60]|import\s*\(?\s*['"\x60]${SPECIFIER}['"\x60]|require\s*\(\s*['"\x60]${SPECIFIER}['"\x60])`,
  'g',
);

/**
 * Per-byte flags: 1 inside a comment or a string literal, 0 in code. Import
 * specifiers are strings, so a match is only real when its keyword starts in
 * code — a `"from '@discordjs/rest'"` inside a quoted fixture is text, not an
 * import.
 */
function nonCodeMask(source: string): Uint8Array {
  const mask = new Uint8Array(source.length);
  let state: 'code' | 'line' | 'block' | 'string' = 'code';
  let quote = '';
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (state === 'line') {
      if (char === '\n') {
        state = 'code';
      } else {
        mask[index] = 1;
      }
      continue;
    }
    if (state === 'block') {
      mask[index] = 1;
      if (char === '*' && next === '/') {
        mask[index + 1] = 1;
        index += 1;
        state = 'code';
      }
      continue;
    }
    if (state === 'code') {
      if (char === '/' && next === '/') {
        mask[index] = 1;
        mask[index + 1] = 1;
        index += 1;
        state = 'line';
      } else if (char === '/' && next === '*') {
        mask[index] = 1;
        mask[index + 1] = 1;
        index += 1;
        state = 'block';
      } else if (char === "'" || char === '"' || char === '`') {
        mask[index] = 1;
        state = 'string';
        quote = char;
      }
      continue;
    }
    // Inside a string: the quotes and escaped bytes are all non-code.
    mask[index] = 1;
    if (char === '\\') {
      mask[index + 1] = 1;
      index += 1;
      continue;
    }
    if (char === quote) {
      state = 'code';
    }
  }
  return mask;
}

/** The 1-based lines whose Discord SDK import sits in code, not in prose or a string. */
function findDiscordSdkImports(source: string): readonly number[] {
  const mask = nonCodeMask(source);
  const lines: number[] = [];
  for (const match of source.matchAll(DISCORD_SDK_IMPORT)) {
    if (mask[match.index] === 0) {
      lines.push(source.slice(0, match.index).split('\n').length);
    }
  }
  return lines;
}

function* sourceFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      yield* sourceFiles(path);
    } else if (entry.name.endsWith('.ts')) {
      yield path;
    }
  }
}

describe('Discord SDK import boundary', () => {
  test('no Discord SDK import survives outside the allowlist', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC_ROOT)) {
      const path = relative(SRC_ROOT, file).split(sep).join('/');
      if (isAllowlisted(path)) {
        continue;
      }
      const hits = findDiscordSdkImports(readFileSync(file, 'utf8'));
      if (hits.length > 0) {
        offenders.push(`${path}:${hits.join(',')}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('every allowlist entry names a real path', () => {
    const files = new Set<string>();
    for (const file of sourceFiles(SRC_ROOT)) {
      files.add(relative(SRC_ROOT, file).split(sep).join('/'));
    }
    const stale = Object.keys(ALLOWLIST).filter((entry) =>
      entry.endsWith('/') ? ![...files].some((file) => file.startsWith(entry)) : !files.has(entry),
    );
    expect(stale).toEqual([]);
  });

  test('the allowlisted directories really use the SDK, so the boundary is not vacuous', () => {
    const importing = new Set<string>();
    for (const file of sourceFiles(SRC_ROOT)) {
      const path = relative(SRC_ROOT, file).split(sep).join('/');
      if (findDiscordSdkImports(readFileSync(file, 'utf8')).length > 0) {
        importing.add(path);
      }
    }
    expect([...importing].some((path) => path.startsWith('adapters/local-monolith/discord/'))).toBe(true);
  });

  test('the scanner catches every Discord SDK import form', () => {
    expect(findDiscordSdkImports("import { REST } from '@discordjs/rest';")).toEqual([1]);
    expect(findDiscordSdkImports('import { WebSocketManager } from "@discordjs/ws";')).toEqual([1]);
    expect(findDiscordSdkImports("import type { APIUser } from 'discord-api-types/v10';")).toEqual([1]);
    expect(findDiscordSdkImports("import {Routes} from 'discord-api-types/v10'")).toEqual([1]);
    expect(findDiscordSdkImports("export { REST } from '@discordjs/rest';")).toEqual([1]);
    expect(findDiscordSdkImports("export type { APIUser } from 'discord-api-types/payloads/v10';")).toEqual([1]);
    expect(findDiscordSdkImports("import '@discordjs/ws';")).toEqual([1]);
    expect(findDiscordSdkImports("const g = require('@discordjs/rest');")).toEqual([1]);
    expect(findDiscordSdkImports("const g = await import('discord-api-types/v10');")).toEqual([1]);
    expect(findDiscordSdkImports("const m = await import ( '@discordjs/util' );")).toEqual([1]);
    expect(findDiscordSdkImports("import { Client } from 'discord.js';")).toEqual([1]);
    expect(findDiscordSdkImports("import { Client } from 'discord.js/typings';")).toEqual([1]);
    expect(findDiscordSdkImports("const x = 1;\nimport { REST } from '@discordjs/rest';")).toEqual([2]);
    expect(findDiscordSdkImports("const m = from\n  '@discordjs/ws';")).toEqual([1]);
  });

  test('the scanner ignores comments, strings and lookalike specifiers', () => {
    expect(findDiscordSdkImports("// import { REST } from '@discordjs/rest';\nconst a = 1;")).toEqual([]);
    expect(findDiscordSdkImports("/* an import from 'discord-api-types/v10'\nin prose */ const a = 1;")).toEqual([]);
    expect(findDiscordSdkImports('const s = "from \'@discordjs/rest\'";')).toEqual([]);
    expect(findDiscordSdkImports("const s = `import '@discordjs/ws'`;")).toEqual([]);
    expect(findDiscordSdkImports("import { x } from 'discord-api-types-x';")).toEqual([]);
    expect(findDiscordSdkImports("import { x } from './discord-api-types';")).toEqual([]);
    expect(findDiscordSdkImports("import { x } from 'mydiscord.js';")).toEqual([]);
    expect(findDiscordSdkImports("import { x } from '../discord/index.ts';")).toEqual([]);
    expect(findDiscordSdkImports("const a = Array.from('@discordjs/rest');")).toEqual([]);
    expect(findDiscordSdkImports('const meta = import.meta.url;')).toEqual([]);
  });
});
