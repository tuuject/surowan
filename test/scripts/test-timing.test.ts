import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type VitestFileResult,
  type VitestJsonReport,
  directoryKey,
  directorySummary,
  fileDurationMs,
  median,
  summarize,
  topFiles,
} from '../../scripts/test-timing.ts';

function file(name: string, startTime: number, endTime: number, status = 'passed'): VitestFileResult {
  return { name, startTime, endTime, status, assertionResults: [] };
}

/** A file path vitest would report: absolute, under the working directory. */
function under(...parts: string[]): string {
  return join(process.cwd(), ...parts);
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
});

describe('directorySummary', () => {
  it('groups files by directory at the requested depth', () => {
    const runs = [
      report(
        file(under('test/context/a.test.ts'), 0, 300),
        file(under('test/context/b.test.ts'), 0, 100),
        file(under('test/memo/c.test.ts'), 0, 200),
      ),
    ];
    expect(directorySummary(runs, 2).map((entry) => entry.directory)).toEqual(['test/context', 'test/memo']);
    expect(directorySummary(runs, 2)[0]?.durationMs).toBe(400);
  });

  it('collapses deeper paths to the requested depth', () => {
    const runs = [report(file(under('apps/admin-next/src/deep/a.test.ts'), 0, 10))];
    expect(directorySummary(runs, 2)[0]?.directory).toBe('apps/admin-next');
  });
});

describe('directoryKey', () => {
  it('returns . for a file at the working directory root', () => {
    expect(directoryKey(`${process.cwd()}/root.test.ts`, 2)).toBe('.');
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
