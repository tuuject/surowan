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
 *
 * The per-file cost is `testResults[].endTime - startTime`, the span the file's
 * tests occupied. It excludes transform/import, which vitest reports only in
 * the default reporter's `Duration` summary, so this script is not a substitute
 * for reading that summary.
 */
import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { parseArgs } from 'node:util';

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

/**
 * Collapses a file path to its directory at `depth` path segments, relative to
 * the working directory: `test/context/store.test.ts` at depth 2 is `test/context`.
 * A file at the root is `.`.
 */
export function directoryKey(file: string, depth: number): string {
  const parts = relative(process.cwd(), file)
    .split(/[\\/]+/)
    .filter((part) => part !== '');
  const directories = parts.slice(0, -1);
  if (directories.length === 0) {
    return '.';
  }
  return (depth >= directories.length ? directories : directories.slice(0, depth)).join('/');
}

/** Slowest files by median duration across the given runs. */
export function topFiles(reports: readonly VitestJsonReport[], limit: number): FileTiming[] {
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
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, limit);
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
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help === true) {
    console.log('usage: node scripts/test-timing.ts [--top N] [--depth N] <vitest-json> [<vitest-json> ...]');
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
    const report = await readReport(path);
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

  const slowest = topFiles(reports, top);
  const slowestTotal = slowest.reduce((sum, entry) => sum + entry.durationMs, 0);
  console.log(`\nTop ${slowest.length} slowest files (median endTime - startTime):`);
  for (const [index, entry] of slowest.entries()) {
    console.log(
      `  ${String(index + 1).padStart(3)}  ${formatDuration(entry.durationMs).padStart(9)}` +
        `  ${formatPercent(entry.durationMs, slowestTotal).padStart(6)}  ${relative(process.cwd(), entry.file)}`,
    );
  }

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

if (import.meta.main) {
  await main();
}
