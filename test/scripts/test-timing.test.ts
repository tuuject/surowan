import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  deriveRoot,
  directoryKey,
  directorySummary,
  fileDurationMs,
  median,
  relativizeReport,
  summarize,
  topFiles,
  topFilesBreakdown,
  type VitestFileResult,
  type VitestJsonReport,
} from '../../scripts/test-timing.ts';

function file(name: string, startTime: number, endTime: number, status = 'passed'): VitestFileResult {
  return { name, startTime, endTime, status, assertionResults: [] };
}

function report(...results: VitestFileResult[]): VitestJsonReport {
  return { testResults: results };
}

describe('median', () => {
  it('returns 0 for no values', () => {
    expect(median([])).toBe(0);
  });

  it('takes the middle value of an odd count', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it('averages the two middle values of an even count', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('fileDurationMs', () => {
  it('is the span the file tests occupied', () => {
    expect(fileDurationMs(file('a.test.ts', 100, 1500))).toBe(1400);
  });
});

describe('deriveRoot', () => {
  it('returns the deepest directory shared by every file', () => {
    expect(deriveRoot(['/repo/test/a.test.ts', '/repo/apps/admin/b.test.ts'])).toBe('/repo');
  });

  it('returns null for a single file or already-relative names', () => {
    expect(deriveRoot(['/repo/a.test.ts'])).toBeNull();
    expect(deriveRoot(['test/a.test.ts', 'apps/b.test.ts'])).toBeNull();
  });
});

describe('relativizeReport', () => {
  it('rewrites file names relative to the given root', () => {
    const normalized = relativizeReport(
      report(file('/home/alice/surowan/test/x.test.ts', 0, 10)),
      '/home/alice/surowan',
    );
    expect(normalized.testResults[0]?.name).toBe('test/x.test.ts');
  });

  it('throws rather than grouping a file outside the root', () => {
    expect(() => relativizeReport(report(file('/other/x.test.ts', 0, 1)), '/repo')).toThrow(/not inside/);
  });
});

describe('directoryKey', () => {
  it('groups a repo-relative path at the requested depth', () => {
    expect(directoryKey('test/context/store.test.ts', 2)).toBe('test/context');
    expect(directoryKey('test/context/store.test.ts', 1)).toBe('test');
    expect(directoryKey('root.test.ts', 2)).toBe('.');
  });
});

describe('topFiles', () => {
  it('sorts by median duration across runs and limits the list', () => {
    const runs = [
      report(file('slow.test.ts', 0, 1000), file('fast.test.ts', 0, 10)),
      report(file('slow.test.ts', 0, 2000), file('fast.test.ts', 0, 20)),
      report(file('slow.test.ts', 0, 3000), file('fast.test.ts', 0, 30)),
    ];
    expect(topFiles(runs, 1)).toEqual([{ file: 'slow.test.ts', durationMs: 2000 }]);
    expect(topFiles(runs, 5).map((entry) => entry.file)).toEqual(['slow.test.ts', 'fast.test.ts']);
  });

  it('uses the durations a file actually has when a run omits it', () => {
    const runs = [report(file('a.test.ts', 0, 100)), report(file('b.test.ts', 0, 50))];
    expect(topFiles(runs, 5)).toEqual([
      { file: 'a.test.ts', durationMs: 100 },
      { file: 'b.test.ts', durationMs: 50 },
    ]);
  });

  it('merges reports from different checkout roots into one row', () => {
    const local = relativizeReport(
      report(file('/home/alice/surowan/test/pairing/x.test.ts', 0, 300)),
      '/home/alice/surowan',
    );
    const ci = relativizeReport(
      report(file('/runner/_work/surowan/surowan/test/pairing/x.test.ts', 0, 500)),
      '/runner/_work/surowan/surowan',
    );
    expect(topFiles([local, ci], 5)).toEqual([{ file: 'test/pairing/x.test.ts', durationMs: 400 }]);
  });
});

describe('topFilesBreakdown', () => {
  it('shares are of every file, not of the selected top N', () => {
    const runs = [report(file('a.test.ts', 0, 100), file('b.test.ts', 0, 200), file('c.test.ts', 0, 700))];
    const breakdown = topFilesBreakdown(runs, 2);
    expect(breakdown.slowest.map((entry) => entry.file)).toEqual(['c.test.ts', 'b.test.ts']);
    expect(breakdown.slowestTotalMs).toBe(900);
    expect(breakdown.totalMs).toBe(1000);
  });
});

describe('directorySummary', () => {
  it('groups files by directory at the requested depth', () => {
    const runs = [
      report(
        file('test/context/a.test.ts', 0, 300),
        file('test/context/b.test.ts', 0, 100),
        file('test/memo/c.test.ts', 0, 200),
      ),
    ];
    expect(directorySummary(runs, 2).map((entry) => entry.directory)).toEqual(['test/context', 'test/memo']);
    expect(directorySummary(runs, 2)[0]?.durationMs).toBe(400);
  });

  it('collapses deeper paths to the requested depth', () => {
    const runs = [report(file('apps/admin-next/src/deep/a.test.ts', 0, 10))];
    expect(directorySummary(runs, 2)[0]?.directory).toBe('apps/admin-next');
  });

  it('gives the same result from any working directory', () => {
    const raw = report(file('/repo/test/x/a.test.ts', 0, 100), file('/repo/apps/admin-next/src/b.test.ts', 0, 200));
    const summarizeFromRepo = (): string =>
      directorySummary([relativizeReport(raw, deriveRoot(raw.testResults.map((r) => r.name)) ?? '.')], 2)
        .map((entry) => `${entry.directory}:${entry.durationMs}`)
        .join(',');
    const before = summarizeFromRepo();
    const cwd = process.cwd();
    try {
      process.chdir(tmpdir());
      expect(summarizeFromRepo()).toBe(before);
      expect(before).toBe('apps/admin-next:200,test/x:100');
    } finally {
      process.chdir(cwd);
    }
  });
});

describe('summarize', () => {
  it('counts files and tests, preferring the report totals', () => {
    const summary = summarize('run.json', {
      ...report(file('a.test.ts', 0, 10), file('b.test.ts', 0, 20, 'failed')),
      numTotalTests: 7,
      numPassedTests: 6,
      numFailedTests: 1,
    });
    expect(summary).toMatchObject({
      fileCount: 2,
      failedFiles: 1,
      totalTests: 7,
      passedTests: 6,
      failedTests: 1,
      fileTimeMs: 30,
    });
  });
});
