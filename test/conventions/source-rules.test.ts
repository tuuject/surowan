/**
 * Source-layout rules that AGENTS.md used to state as prose. Each one is a
 * scan with a short allowlist; an entry names why the exception stays.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { findLines, formatHits, listFiles, REPO_ROOT, readRepoFile } from './shared.ts';

const SRC_FILES = listFiles('src');

describe('database access', () => {
  /**
   * Business queries go through `store.orm` (Drizzle). The raw better-sqlite3
   * handle is for the connection layer and diagnostics only; scripts/ and
   * test/ are outside this rule because they are not the business layer.
   */
  const RAW_HANDLE_ALLOWED: Readonly<Record<string, string>> = {
    'src/adapters/local-monolith/database.ts': 'opens the connection, sets pragmas and runs migrations',
    'src/doctor/index.ts': 'doctor probes the real database file',
    'src/plugins/image/service.ts': 'the image core builds its own Drizzle instance over the shared connection',
    'src/plugins/services.ts': 'lends the connection to a bundled plugin that sets coreData, and to no other',
  };

  test('the raw database handle stays in the connection layer and doctor', () => {
    const hits = findLines(SRC_FILES, /\bstore\.db\b|\.db\.(?:prepare|exec|pragma|transaction)\(/).filter(
      (hit) => RAW_HANDLE_ALLOWED[hit.file] === undefined,
    );
    expect(hits, `use store.orm instead of the raw handle:\n${formatHits(hits)}`).toEqual([]);
  });

  /**
   * Canonical Conversation Context history has one writer. Any other module
   * that inserts or rewrites context rows forks it from the Pi transcript and
   * `context_refs`, which is the bug class the single-writer rule exists for.
   */
  const CONTEXT_WRITERS: Readonly<Record<string, string>> = {
    'src/context/store/index.ts': 'ConversationContextStore, the single writer',
    'src/context/refs.ts': 'capability refs for a context (context_refs only)',
    'src/store/store.ts': 'retention purge of expired context_refs',
    'src/ingress/admin/chat/data.ts': 'clears active_invocation_id when a chat is removed; never touches history',
  };

  test('only ConversationContextStore writes canonical context rows', () => {
    const write =
      /\.(?:insert|update|delete)\(\s*(?:contextMessages|conversationContexts|contextRefs)\b|\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:context_messages|conversation_contexts|context_refs)\b/;
    const hits = findLines(SRC_FILES, write).filter((hit) => CONTEXT_WRITERS[hit.file] === undefined);
    expect(hits, `route context writes through ConversationContextStore:\n${formatHits(hits)}`).toEqual([]);
    const messageWrites = findLines(
      SRC_FILES,
      /\.(?:insert|update|delete)\(\s*contextMessages\b|(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+context_messages\b/,
    );
    expect(
      messageWrites.filter((hit) => hit.file !== 'src/context/store/index.ts'),
      'context_messages has exactly one writer',
    ).toEqual([]);
  });

  /**
   * `model_calls` and `bucket_decisions` are purged with their invocations and
   * batches; the spending ledger is what keeps a charge. A statement that
   * writes a `cost` there must be followed by its src/store/cost-ledger.ts
   * writer, or the charge disappears from the cost page after the retention
   * window. Counted per file: a Drizzle statement runs from its builder call
   * to the terminal `.run(` / `.get(` / `.all(`, a raw SQL one is its line.
   */
  const LEDGERED_WRITES = [
    {
      builder: /\.(?:insert|update)\(\s*modelCalls\s*\)/g,
      raw: /\b(?:INSERT\s+INTO|UPDATE)\s+model_calls\b/g,
      recorder: 'recordModelCallCharge(',
    },
    {
      builder: /\.(?:insert|update)\(\s*bucketDecisions\s*\)/g,
      raw: /\b(?:INSERT\s+INTO|UPDATE)\s+bucket_decisions\b/g,
      recorder: 'recordDecisionCharge(',
    },
  ];

  test('every cost written to an audit row is copied into the spending ledger', () => {
    const unrecorded: string[] = [];
    const writesCost = (statement: string): boolean => /\bcost\b/.test(statement);
    for (const file of SRC_FILES) {
      const source = readRepoFile(file);
      for (const { builder, raw, recorder } of LEDGERED_WRITES) {
        let costWrites = 0;
        for (const match of source.matchAll(builder)) {
          const rest = source.slice(match.index);
          const end = rest.search(/\.(?:run|get|all)\b/);
          costWrites += writesCost(end === -1 ? rest : rest.slice(0, end)) ? 1 : 0;
        }
        for (const match of source.matchAll(raw)) {
          const rest = source.slice(match.index);
          costWrites += writesCost(rest.slice(0, rest.indexOf('\n'))) ? 1 : 0;
        }
        const recorded = source.split(recorder).length - 1;
        if (costWrites > recorded) {
          unrecorded.push(`${file}: ${costWrites} cost write(s), ${recorded} ${recorder}...) call(s)`);
        }
      }
    }
    expect(unrecorded, 'call the src/store/cost-ledger.ts writer after the write').toEqual([]);
    const settled = readRepoFile('packages/image-service/src/worker/generation.ts');
    expect(settled, 'a finished image attempt notifies the host ledger').toContain('deps.attemptSettled?.(attemptId)');
  });
});

describe('identifiers', () => {
  /**
   * Discord IDs are 64-bit Snowflakes. A JSON number or `Number()` silently
   * rounds anything above 2^53, so Discord code keeps them as decimal strings
   * at the edges and `bigint` in the store.
   */
  const DISCORD_FILES = SRC_FILES.filter((file) => /discord/i.test(file));
  const NUMBER_CONVERSION_ALLOWED: readonly string[] = [
    // Discord's API error code is a small integer, not an ID.
    'discord_code: Number(error.code)',
  ];

  test('Discord code never converts IDs through Number or parseInt', () => {
    expect(DISCORD_FILES.length).toBeGreaterThan(10);
    const hits = findLines(
      DISCORD_FILES,
      /\b(?:Number|parseInt|parseFloat)\s*\(|Number\.(?:parseInt|parseFloat)\s*\(/,
    ).filter((hit) => !NUMBER_CONVERSION_ALLOWED.some((allowed) => hit.text.includes(allowed)));
    expect(hits, `keep Snowflakes as strings or bigint:\n${formatHits(hits)}`).toEqual([]);
  });
});

describe('runtime APIs', () => {
  test('directories come from import.meta.dirname, not CommonJS globals or fileURLToPath', () => {
    const files = [
      ...SRC_FILES,
      ...listFiles('scripts'),
      ...listFiles('test').filter((file) => !file.startsWith('test/conventions/')),
      ...listFiles('packages', (name) => name.endsWith('.ts')).filter((file) => !file.includes('/fixtures/')),
    ];
    const hits = findLines(files, /\b__dirname\b|\b__filename\b|fileURLToPath\(\s*import\.meta\.url\s*\)/);
    expect(hits, formatHits(hits)).toEqual([]);
  });
});

describe('directory layout', () => {
  /**
   * Three or more same-prefix siblings become a directory named after the
   * prefix (`telegram-host.ts` + `telegram-instance.ts` + … → `telegram/`).
   * Inside a subsystem directory a sub-topic prefix may stay, as listed here.
   */
  const SUBTOPIC_PREFIXES: Readonly<Record<string, string>> = {
    'src/orchestration/agent-runtime|run': 'run phases inside the agent runtime',
    'src/adapters/local-monolith/telegram|connection': 'connection lifecycle inside the Telegram adapter',
    'src/adapters/local-monolith/discord|connection': 'connection lifecycle inside the Discord adapter',
    'src/adapters/local-monolith/config|reload': 'reload steps inside the config adapter',
    'src/adapters/local-monolith/runtime|serve': 'serve wiring inside the runtime adapter',
    'src/ingress/admin/audit|invocation': 'invocation queries inside the audit routes',
    'src/orchestration/replay|tools': 'replayed tool groups inside replay',
    'src/platform|tool': 'predates the rule; move to src/platform/tool/ when next touched',
  };

  test('three or more same-prefix source files live in a directory of that name', () => {
    const groups = new Map<string, string[]>();
    for (const file of SRC_FILES) {
      const slash = file.lastIndexOf('/');
      const name = file.slice(slash + 1);
      const dash = name.indexOf('-');
      if (dash <= 0) {
        continue;
      }
      const key = `${file.slice(0, slash)}|${name.slice(0, dash)}`;
      groups.set(key, [...(groups.get(key) ?? []), name]);
    }
    const flat = [...groups.entries()]
      .filter(([key, names]) => names.length >= 3 && SUBTOPIC_PREFIXES[key] === undefined)
      .map(([key, names]) => `${key.replace('|', '/')}-*: ${names.join(', ')}`);
    expect(flat, 'move the group into a directory named after the prefix').toEqual([]);
  });

  /** Root-level test files that predate the topic directories. Do not add to this list. */
  const ROOT_TESTS = new Set([
    'conversation-runtime.test.ts',
    'doctor-discord.test.ts',
    'doctor-telegram.test.ts',
    'duplicate-send-guard.test.ts',
    'file-token-limit.test.ts',
    'helpers.ts',
    'load-env.test.ts',
    'manual-links.test.ts',
    'manual-pack.test.ts',
    'mcp.test.ts',
    'npm-release.test.ts',
    'operations.test.ts',
    'plugins.test.ts',
    'providers.test.ts',
    'reconcile-daily-token-usage.test.ts',
    'serve-signals.test.ts',
    'skills.test.ts',
    'sleep.test.ts',
    'sticker-sets.test.ts',
    'stickers.test.ts',
    'store-boundary.test.ts',
    'system-resources.test.ts',
    'token-usage.test.ts',
    'tool-schema.test.ts',
    'tui-configure.test.ts',
    'tui-secret-ref.test.ts',
    'typing.test.ts',
    'version.test.ts',
    'warnings-discord.test.ts',
    'warnings.test.ts',
  ]);

  test('new tests go into test/<topic>/ without repeating the topic in the file name', () => {
    const files = listFiles('test');
    const rootFiles = files.filter((file) => file.split('/').length === 2).map((file) => file.slice('test/'.length));
    expect(
      rootFiles.filter((name) => !ROOT_TESTS.has(name)),
      'put new tests in a topic directory',
    ).toEqual([]);
    const prefixed = files.filter((file) => {
      const [, topic, name] = file.split('/');
      return name !== undefined && file.split('/').length === 3 && name.startsWith(`${topic}-`);
    });
    expect(prefixed.filter((file) => file !== 'test/pairing/pairing-flow.test.ts')).toEqual([]);
  });
});

describe('deployed contracts', () => {
  /**
   * `plasticwan` is the internal codename. These identifiers are read by
   * existing deployments or by the published surowan-utils client, so a brand
   * rename must not touch them.
   */
  const CODENAME_IDENTIFIERS: ReadonlyArray<readonly [string, string]> = [
    ['PLASTICWAN_SUPERVISED', 'src/ingress/admin/control.ts'],
    ['plasticwan_admin', 'src/ingress/admin/routes/auth.ts'],
    ['plasticwan_passkey', 'src/ingress/admin/routes/auth.ts'],
    ['x-plasticwan-media-variant', 'src/ingress/admin/inspection.ts'],
    ['x-plasticwan-media-variant', 'packages/cli/src/client.ts'],
    ['plasticwan.invocation-snapshot', 'src/store/schema/invocation.ts'],
  ];

  test.each(CODENAME_IDENTIFIERS)('%s is still spelled the same in %s', (identifier, file) => {
    expect(readRepoFile(file)).toContain(identifier);
  });

  test('the compose service keeps its codename', () => {
    expect(readRepoFile('docker-compose.yml')).toMatch(/^ {2}plasticwan:$/m);
  });
});

describe('configuration that guards the rest', () => {
  test('the root tsconfig keeps its strictness and erasable-syntax flags', () => {
    const options = (JSON.parse(readRepoFile('tsconfig.json')) as { compilerOptions: Record<string, unknown> })
      .compilerOptions;
    for (const flag of [
      'strict',
      'noUncheckedIndexedAccess',
      'exactOptionalPropertyTypes',
      'erasableSyntaxOnly',
      'verbatimModuleSyntax',
      'allowImportingTsExtensions',
    ]) {
      expect(options[flag], flag).toBe(true);
    }
    expect(options.module).toBe('nodenext');
  });

  test.each(['apps/admin-next/tsconfig.json', 'apps/docs/tsconfig.json'])('%s keeps noImplicitReturns', (file) => {
    expect(readRepoFile(file)).toMatch(/"noImplicitReturns":\s*true/);
  });

  test('local data, secrets and installed skills stay out of git', () => {
    const ignored = new Set(readRepoFile('.gitignore').split('\n'));
    for (const entry of ['dev-data/', 'key.json', '*.sqlite', '.env', '.agents/skills/', '.claude/skills/']) {
      expect(ignored.has(entry), entry).toBe(true);
    }
  });

  test('git hooks are wired for commits', () => {
    for (const hook of ['pre-commit', 'commit-msg']) {
      expect(existsSync(join(REPO_ROOT, '.githooks', hook)), hook).toBe(true);
    }
  });
});
