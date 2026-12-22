import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decideSkip,
  type SkipDecision,
  type WorkflowJob,
  type WorkflowRun,
  run,
  VERIFIED_JOB,
} from '../../scripts/ci/skip-verify.ts';

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const NOW = new Date('2026-12-22T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function iso(offsetMs: number): string {
  return new Date(NOW.getTime() + offsetMs).toISOString();
}

function aRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 1,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    event: 'push',
    head_branch: 'develop',
    head_sha: SHA,
    created_at: iso(-DAY),
    html_url: 'https://github.com/tuuject/surowan/actions/runs/1',
    ...overrides,
  };
}

function jobsFor(...jobs: WorkflowJob[]): Map<number, WorkflowJob[]> {
  return new Map([[1, jobs]]);
}

const verifySuccess: WorkflowJob = { name: VERIFIED_JOB, conclusion: 'success' };

function decide(overrides: Partial<Parameters<typeof decideSkip>[0]> = {}): SkipDecision {
  return decideSkip({
    sha: SHA,
    isMainPush: true,
    now: NOW,
    runs: [aRun()],
    jobs: jobsFor(verifySuccess),
    ...overrides,
  });
}

describe('decideSkip', () => {
  it('skips on a successful develop push run of the same commit with a passing verify job', () => {
    const decision = decide();
    expect(decision.skip).toBe(true);
    expect(decision.reason).toContain('1');
    expect(decision.run).toEqual({
      id: 1,
      url: 'https://github.com/tuuject/surowan/actions/runs/1',
      createdAt: iso(-DAY),
    });
  });

  it('does not skip on a pull request run of the same commit', () => {
    expect(decide({ runs: [aRun({ event: 'pull_request', head_branch: 'feature/x' })] }).skip).toBe(false);
  });

  it('does not skip on a develop run of a different commit', () => {
    expect(decide({ runs: [aRun({ head_sha: OTHER_SHA })] }).skip).toBe(false);
  });

  it('does not skip on a push to a branch other than develop', () => {
    expect(decide({ runs: [aRun({ head_branch: 'feature/x' })] }).skip).toBe(false);
  });

  it('does not skip on a cancelled or failed run', () => {
    for (const conclusion of ['cancelled', 'failure', 'timed_out', 'skipped']) {
      expect(decide({ runs: [aRun({ conclusion })] }).skip, conclusion).toBe(false);
    }
  });

  it('does not skip on a run that has not completed', () => {
    expect(decide({ runs: [aRun({ status: 'in_progress' })] }).skip).toBe(false);
  });

  it('does not skip on a run outside the seven-day window', () => {
    expect(decide({ runs: [aRun({ created_at: iso(-8 * DAY) })] }).skip).toBe(false);
  });

  it('skips at the exact edge of the window and not one millisecond past it', () => {
    expect(decide({ runs: [aRun({ created_at: iso(-7 * DAY) })] }).skip).toBe(true);
    expect(decide({ runs: [aRun({ created_at: iso(-7 * DAY - 1) })] }).skip).toBe(false);
  });

  it('honours a custom window', () => {
    expect(decide({ maxAgeDays: 30, runs: [aRun({ created_at: iso(-8 * DAY) })] }).skip).toBe(true);
  });

  it('does not skip when the verify job was skipped', () => {
    expect(decide({ jobs: jobsFor({ name: VERIFIED_JOB, conclusion: 'skipped' }) }).skip).toBe(false);
  });

  it('does not skip when only another job succeeded', () => {
    expect(decide({ jobs: jobsFor({ name: 'build', conclusion: 'success' }) }).skip).toBe(false);
  });

  it('does not skip when the run has no jobs at all', () => {
    expect(decide({ jobs: new Map() }).skip).toBe(false);
  });

  it('does not skip when the run has no attempt number to pin its jobs to', () => {
    expect(decide({ runs: [aRun({ run_attempt: 0 })] }).skip).toBe(false);
  });

  it('does not skip on a develop push (only main may skip)', () => {
    expect(decide({ isMainPush: false }).skip).toBe(false);
  });

  it('does not skip on a tag push', () => {
    expect(decide({ isMainPush: false, runs: [aRun({ head_branch: null })] }).skip).toBe(false);
  });

  it('does not skip when the SHA is not a full commit', () => {
    expect(decide({ sha: 'abc1234' }).skip).toBe(false);
  });

  it('does not skip when the lookup failed', () => {
    const decision = decide({ runs: undefined, jobs: undefined, error: new Error('HTTP 403') });
    expect(decision.skip).toBe(false);
    expect(decision.reason).toContain('HTTP 403');
  });

  it('uses an older matching run when the newest one does not qualify', () => {
    const runs = [aRun({ id: 2, created_at: iso(-1 * 60 * 60 * 1000) }), aRun({ id: 1, created_at: iso(-DAY) })];
    const jobs = new Map<number, WorkflowJob[]>([
      [2, [{ name: VERIFIED_JOB, conclusion: 'failure' }]],
      [1, [verifySuccess]],
    ]);
    const decision = decide({ runs, jobs });
    expect(decision.skip).toBe(true);
    expect(decision.run?.id).toBe(1);
  });

  it('prefers the newest qualifying run', () => {
    const runs = [aRun({ id: 1, created_at: iso(-DAY) }), aRun({ id: 2, created_at: iso(-2 * 60 * 60 * 1000) })];
    const jobs = new Map<number, WorkflowJob[]>([
      [1, [verifySuccess]],
      [2, [verifySuccess]],
    ]);
    expect(decide({ runs, jobs }).run?.id).toBe(2);
  });
});

describe('run', () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function outputFile(): string {
    const directory = mkdtempSync(join(tmpdir(), 'skip-verify-'));
    directories.push(directory);
    return join(directory, 'output');
  }

  function env(overrides: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv {
    return {
      GITHUB_SHA: SHA,
      GITHUB_REPOSITORY: 'tuuject/surowan',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/main',
      ...overrides,
    };
  }

  const lookup = (): { runs: WorkflowRun[]; jobs: Map<number, WorkflowJob[]> } => ({
    runs: [aRun()],
    jobs: jobsFor(verifySuccess),
  });

  it('writes skip=true and the run for a main push that was verified on develop', () => {
    const path = outputFile();
    const decision = run(env({ GITHUB_OUTPUT: path }), lookup, NOW);
    expect(decision.skip).toBe(true);
    expect(readFileSync(path, 'utf8')).toContain(`skip=true\n`);
    expect(readFileSync(path, 'utf8')).toContain('run_id=1\n');
  });

  it('writes skip=false but still reports the would-skip run on a non-main event', () => {
    const path = outputFile();
    const decision = run(
      env({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge', GITHUB_OUTPUT: path }),
      lookup,
      NOW,
    );
    expect(decision.skip).toBe(false);
    const written = readFileSync(path, 'utf8');
    expect(written).toContain('skip=false\n');
    expect(written).toContain('run_id=\n');
  });

  it('resolves a failed lookup to skip=false without throwing', () => {
    const path = outputFile();
    const decision = run(
      env({ GITHUB_OUTPUT: path }),
      () => {
        throw new Error('gh: not logged in');
      },
      NOW,
    );
    expect(decision.skip).toBe(false);
    expect(readFileSync(path, 'utf8')).toContain('skip=false\n');
  });

  it('resolves a missing GITHUB_REPOSITORY to skip=false', () => {
    const decision = run(env({ GITHUB_REPOSITORY: '' }), lookup, NOW);
    expect(decision.skip).toBe(false);
    expect(decision.reason).toContain('GITHUB_REPOSITORY');
  });
});
