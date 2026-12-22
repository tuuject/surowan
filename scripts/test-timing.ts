/**
 * Read-only helper for vitest's JSON reporter output. It answers the question
 * the suite baseline needs: which test files dominate the wall time, and where
 * does that time sit by directory. Feed it one or more `--reporter=json` files
 * (for example three consecutive runs) and it reports the median per file, so
 * a single noisy run cannot move the numbers.
 *
 * Usage:
 *   node scripts/test-timing.ts .vitest/local-1.json
 *   node scripts/test-timing.ts --top 30 .vitest/local-1.json .vitest/local-2.json .vitest/local-3.json
 *   node scripts/test-timing.ts --root /runner/_work/surowan/surowan timing.json
 *
 * The per-file cost is `testResults[].endTime - startTime`, the span the file's
 * tests occupied. It excludes transform/import, which vitest reports only in
 * the default reporter's `Duration` summary, so this script is not a substitute
 * for reading that summary.
 *
 * vitest's JSON has no `root` field, so a report's file names are made relative
 * to the checkout root derived from the common directory prefix of all of them.
 * That is what lets a local run and a CI runner's run of the same suite merge
 * into one median. The prefix is only as shallow as the files allow: a report
 * whose files all sit under one subtree (a single file, or a filtered run of
 * only `test/**`) derives a root below the real checkout root. Pass `--root`
 * for those rather than silently grouping them under a wrong directory.
 */
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

export interface VitestAssertionResult {
  readonly status: string;
  readonly duration?: number;
}

export interface VitestFileResult {
  readonly name: string;
  readonly status: string;
  readonly startTime: number;
  readonly endTime: number;
  readonly assertionResults?: readonly VitestAssertionResult[];
}

export interface VitestJsonReport {
  readonly testResults: readonly VitestFileResult[];
  readonly numTotalTests?: number;
  readonly numPassedTests?: number;
  readonly numFailedTests?: number;
  readonly numPendingTests?: number;
}

export interface FileTiming {
  readonly file: string;
  readonly durationMs: number;
}

export interface DirectoryTiming {
  readonly directory: string;
  readonly durationMs: number;
}

export interface RunSummary {
  readonly label: string;
  readonly fileCount: number;
  readonly failedFiles: number;
  readonly totalTests: number;
  readonly passedTests: number;
  readonly failedTests: number;
  readonly fileTimeMs: number;
}

/** The wall time a file's tests occupied, as vitest's JSON reporter recorded it. */
export function fileDurationMs(result: VitestFileResult): number {
  return result.endTime - result.startTime;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle] ?? 0;
  }
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/**
 * Deepest directory containing every absolute file name, or null when it cannot
 * be derived (a single file, or names that are already relative).
 */
export function deriveRoot(files: readonly string[]): string | null {
  const first = files[0];
  if (files.length < 2 || first === undefined || !files.every((file) => isAbsolute(file))) {
    return null;
  }
  let root = dirname(first);
  for (const file of files.slice(1)) {
    const directory = dirname(file);
    while (!isWithin(root, directory)) {
      const parent = dirname(root);
      if (parent === root) {
        return root;
      }
      root = parent;
    }
  }
  return root;
}

function relativeTo(root: string, file: string): string {
  const rel = relative(root, file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`file ${file} is not inside the checkout root ${root}`);
  }
  return rel.split(sep).join('/');
}

/** Rewrites a report's file names as paths relative to `root`. */
export function relativizeReport(report: VitestJsonReport, root: string): VitestJsonReport {
  return {
    ...report,
    testResults: report.testResults.map((result) => ({ ...result, name: relativeTo(root, result.name) })),
  };
}

/**
 * Collapses a repo-relative file path to its directory at `depth` segments:
 * `test/context/store.test.ts` at depth 2 is `test/context`. A file at the
 * repository root is `.`. Never consults the working directory.
 */
export function directoryKey(file: string, depth: number): string {
  const parts = file.split(/[\\/]+/).filter((part) => part !== '');
  const directories = parts.slice(0, -1);
  if (directories.length === 0) {
    return '.';
  }
  return (depth >= directories.length ? directories : directories.slice(0, depth)).join('/');
}

/** Every file's median duration across the given runs, slowest first. */
export function fileTimings(reports: readonly VitestJsonReport[]): FileTiming[] {
  const byFile = new Map<string, number[]>();
  for (const report of reports) {
    for (const result of report.testResults) {
      const durations = byFile.get(result.name) ?? [];
      durations.push(fileDurationMs(result));
      byFile.set(result.name, durations);
    }
  }
  return [...byFile]
    .map(([file, durations]) => ({ file, durationMs: median(durations) }))
    .sort((a, b) => b.durationMs - a.durationMs);
}

/** Slowest files by median duration across the given runs. */
export function topFiles(reports: readonly VitestJsonReport[], limit: number): FileTiming[] {
  return fileTimings(reports).slice(0, limit);
}

export interface TopFilesBreakdown {
  /** The `limit` slowest files. */
  readonly slowest: readonly FileTiming[];
  /** Median duration summed over every file, the denominator for shares. */
  readonly totalMs: number;
  /** Median duration summed over `slowest`. */
  readonly slowestTotalMs: number;
}

/** The slowest `limit` files plus the whole-suite total they are shares of. */
export function topFilesBreakdown(reports: readonly VitestJsonReport[], limit: number): TopFilesBreakdown {
  const all = fileTimings(reports);
  const slowest = all.slice(0, limit);
  return {
    slowest,
    totalMs: all.reduce((sum, entry) => sum + entry.durationMs, 0),
    slowestTotalMs: slowest.reduce((sum, entry) => sum + entry.durationMs, 0),
  };
}

/** Per-directory cost, as the median of each run's directory total. */
export function directorySummary(reports: readonly VitestJsonReport[], depth: number): DirectoryTiming[] {
  const perRun = reports.map((report) => {
    const sums = new Map<string, number>();
    for (const result of report.testResults) {
      const key = directoryKey(result.name, depth);
      sums.set(key, (sums.get(key) ?? 0) + fileDurationMs(result));
    }
    return sums;
  });
  const directories = new Set<string>();
  for (const sums of perRun) {
    for (const key of sums.keys()) {
      directories.add(key);
    }
  }
  return [...directories]
    .map((directory) => ({
      directory,
      durationMs: median(perRun.map((sums) => sums.get(directory) ?? 0)),
    }))
    .sort((a, b) => b.durationMs - a.durationMs);
}

export function summarize(label: string, report: VitestJsonReport): RunSummary {
  const totalTests =
    report.numTotalTests ?? report.testResults.reduce((sum, result) => sum + (result.assertionResults?.length ?? 0), 0);
  const failedTests =
    report.numFailedTests ??
    report.testResults.reduce(
      (sum, result) => sum + (result.assertionResults?.filter((assertion) => assertion.status === 'fail').length ?? 0),
      0,
    );
  const passedTests =
    report.numPassedTests ??
    report.testResults.reduce(
      (sum, result) => sum + (result.assertionResults?.filter((assertion) => assertion.status === 'pass').length ?? 0),
      0,
    );
  return {
    label,
    fileCount: report.testResults.length,
    failedFiles: report.testResults.filter((result) => result.status === 'failed').length,
    totalTests,
    passedTests,
    failedTests,
    fileTimeMs: report.testResults.reduce((sum, result) => sum + fileDurationMs(result), 0),
  };
}

function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${(seconds - minutes * 60).toFixed(1)}s`;
}

function formatPercent(part: number, whole: number): string {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : 'n/a';
}

function parseCount(raw: string, name: string, minimum: number): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`--${name} must be an integer >= ${minimum} (got ${raw})`);
  }
  return value;
}

async function readReport(path: string): Promise<VitestJsonReport> {
  const report: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (
    typeof report !== 'object' ||
    report === null ||
    !Array.isArray((report as { testResults?: unknown }).testResults)
  ) {
    throw new Error(`${path} is not a vitest JSON report (missing testResults array)`);
  }
  return report as VitestJsonReport;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      top: { type: 'string', default: '30' },
      depth: { type: 'string', default: '2' },
      root: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help === true) {
    console.log(
      'usage: node scripts/test-timing.ts [--top N] [--depth N] [--root <path>] <vitest-json> [<vitest-json> ...]',
    );
    return;
  }
  if (positionals.length === 0) {
    throw new Error('pass at least one vitest JSON report file');
  }
  const top = parseCount(values.top ?? '30', 'top', 1);
  const depth = parseCount(values.depth ?? '2', 'depth', 1);

  const reports: VitestJsonReport[] = [];
  const summaries: RunSummary[] = [];
  for (const path of positionals) {
    const raw = await readReport(path);
    const override = values.root !== undefined && values.root !== '' ? values.root : undefined;
    const root = override ?? deriveRoot(raw.testResults.map((result) => result.name));
    if (root === null) {
      throw new Error(`${path}: cannot derive the checkout root from its file names; pass --root <path>`);
    }
    const report = relativizeReport(raw, root);
    reports.push(report);
    summaries.push(summarize(path, report));
  }

  console.log(`Runs: ${reports.length}`);
  for (const summary of summaries) {
    console.log(
      `  ${summary.label}  files ${summary.fileCount} (failed ${summary.failedFiles})  tests ${summary.totalTests}` +
        ` (passed ${summary.passedTests}, failed ${summary.failedTests})  file-time ${formatDuration(summary.fileTimeMs)}`,
    );
  }
  if (summaries.length > 1) {
    console.log(`Median file-time: ${formatDuration(median(summaries.map((s) => s.fileTimeMs)))}`);
  }

  // Every file's median, so percentages below are shares of the whole suite.
  const breakdown = topFilesBreakdown(reports, top);
  console.log(`\nTop ${breakdown.slowest.length} slowest files (median endTime - startTime):`);
  for (const [index, entry] of breakdown.slowest.entries()) {
    console.log(
      `  ${String(index + 1).padStart(3)}  ${formatDuration(entry.durationMs).padStart(9)}` +
        `  ${formatPercent(entry.durationMs, breakdown.totalMs).padStart(6)}  ${entry.file}`,
    );
  }
  console.log(
    `  Top ${breakdown.slowest.length} total: ${formatDuration(breakdown.slowestTotalMs)}` +
      ` (${formatPercent(breakdown.slowestTotalMs, breakdown.totalMs)} of all files)`,
  );

  const byDirectory = directorySummary(reports, depth);
  const directoryTotal = byDirectory.reduce((sum, entry) => sum + entry.durationMs, 0);
  console.log(`\nDuration by directory (median of per-run totals, depth ${depth}):`);
  for (const entry of byDirectory) {
    console.log(
      `  ${formatDuration(entry.durationMs).padStart(9)}  ${formatPercent(entry.durationMs, directoryTotal).padStart(6)}` +
        `  ${entry.directory}`,
    );
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
