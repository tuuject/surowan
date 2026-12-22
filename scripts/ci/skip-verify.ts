/**
 * Decide whether a `main` push may skip the Docker workflow's `verify` job
 * because the same commit already passed it on a `develop` push run.
 *
 * `main` only ever receives fast-forwards of `develop` (see
 * `skills/surowan-dev-deploy-production/SKILL.md`), so a commit that passed
 * `verify` on `develop` is already verified. Re-running the same install, lint,
 * check and tests on `main` only delays the deploy.
 *
 * This module is the pure decision; `lookupVerifiedRun` below is the only part
 * that talks to GitHub, and `run` is the CLI. Every uncertainty resolves to
 * "run": a failed or missing lookup, no matching run, a cancelled or failed
 * run, a run outside the age window, a run whose attempt cannot be pinned, a
 * `verify` job that was skipped, a tag push, or any event that is not a push to
 * `main`. The skip is a time saver, never a gate.
 *
 * Usage (the workflow step provides the environment):
 *   GH_TOKEN=... GITHUB_SHA=<full sha> GITHUB_REPOSITORY=tuuject/surowan \
 *     GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/main GITHUB_OUTPUT=... \
 *     node scripts/ci/skip-verify.ts
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The job whose success on `develop` stands in for this run's `verify`. */
export const VERIFIED_JOB = 'verify';
/** How long a `develop` verification stays usable before `verify` runs again. */
export const MAX_VERIFICATION_AGE_DAYS = 7;

/** One `gh api` call must not hang the release gate until the runner times out. */
const API_TIMEOUT_MS = 15_000;
/** The whole lookup, every call included, stays inside this budget. */
const LOOKUP_BUDGET_MS = 45_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const FULL_SHA = /^[a-f0-9]{40}$/;

export interface WorkflowRun {
  readonly id: number;
  /** The attempt whose jobs the decision may read; the run id alone is not enough. */
  readonly run_attempt: number;
  readonly status: string;
  readonly conclusion: string | null;
  readonly event: string;
  readonly head_branch: string | null;
  readonly head_sha: string;
  readonly created_at: string;
  readonly html_url: string;
}

export interface WorkflowJob {
  readonly name: string;
  readonly conclusion: string | null;
}

export interface SkipDecision {
  readonly skip: boolean;
  /** One line, safe to write to `$GITHUB_OUTPUT` and to the step log. */
  readonly reason: string;
  /** The run the skip is based on, present only when `skip` is true. */
  readonly run?: { readonly id: number; readonly url: string; readonly createdAt: string };
}

export interface SkipInput {
  readonly sha: string;
  readonly isMainPush: boolean;
  readonly now: Date;
  /** Runs `lookupVerifiedRun` returned; ignored when `error` is set. */
  readonly runs?: readonly WorkflowRun[] | undefined;
  /** Jobs by run id, as `lookupVerifiedRun` returns them. */
  readonly jobs?: ReadonlyMap<number, readonly WorkflowJob[]> | undefined;
  /** Set when the lookup itself failed. Any failure means "run". */
  readonly error?: unknown;
  readonly maxAgeDays?: number | undefined;
}

/**
 * The single source of truth for the skip. `runs` is every `docker.yml` run the
 * API returned for `sha`; `jobs` maps a run id to the jobs of that run's
 * `run_attempt`. A run qualifies only when it is a successful `push` of this
 * exact commit to `develop`, finished inside the window, and its `verify` job
 * concluded `success`.
 *
 * The event, branch, SHA, attempt and job-name checks are repeated here even
 * though the API query already filters on some of them: the API is not the only
 * caller, and a changed query must not silently widen what counts as "already
 * verified".
 */
export function decideSkip(input: SkipInput): SkipDecision {
  const { sha, isMainPush, now } = input;
  const maxAgeDays = input.maxAgeDays ?? MAX_VERIFICATION_AGE_DAYS;
  if (input.error !== undefined) {
    return { skip: false, reason: `lookup failed, running verify: ${describe(input.error)}` };
  }
  if (!isMainPush) {
    return { skip: false, reason: 'not a push to main' };
  }
  if (!FULL_SHA.test(sha)) {
    return { skip: false, reason: `GITHUB_SHA is not a full commit SHA: ${sha}` };
  }
  const cutoff = now.getTime() - maxAgeDays * DAY_MS;
  const newestFirst = [...(input.runs ?? [])].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const run of newestFirst) {
    if (run.head_sha !== sha || run.event !== 'push' || run.head_branch !== 'develop') {
      continue;
    }
    if (run.status !== 'completed' || run.conclusion !== 'success') {
      continue;
    }
    // Without an attempt number the jobs cannot be pinned to one attempt, so
    // the run cannot be trusted.
    if (!Number.isInteger(run.run_attempt) || run.run_attempt < 1) {
      continue;
    }
    const created = Date.parse(run.created_at);
    if (!Number.isFinite(created) || created < cutoff) {
      continue;
    }
    const verify = (input.jobs?.get(run.id) ?? []).find((job) => job.name === VERIFIED_JOB);
    if (verify?.conclusion !== 'success') {
      continue;
    }
    return {
      skip: true,
      reason: `docker.yml run ${String(run.id)} attempt ${String(run.run_attempt)} verified ${sha} on develop at ${run.created_at}`,
      run: { id: run.id, url: run.html_url, createdAt: run.created_at },
    };
  }
  return {
    skip: false,
    reason: `no successful develop push run of ${sha} with a passing ${VERIFIED_JOB} job in the last ${String(maxAgeDays)} days`,
  };
}

interface RunPage {
  readonly workflow_runs?: readonly WorkflowRun[];
}

interface JobPage {
  readonly jobs?: readonly WorkflowJob[];
}

function ghApi<T>(path: string, deadline: number): T {
  const remaining = deadline - Date.now();
  // A budget overrun is a lookup failure, not a crash: run() turns it into
  // skip=false and the workflow runs the full verify.
  if (remaining <= 0) {
    throw new Error(`lookup time budget of ${String(LOOKUP_BUDGET_MS / 1000)}s exceeded`);
  }
  const stdout = execFileSync('gh', ['api', path], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    // execFileSync throws ETIMEDOUT after this; run() catches it.
    timeout: Math.min(API_TIMEOUT_MS, remaining),
  });
  return JSON.parse(stdout) as T;
}

export interface LookupResult {
  readonly runs: readonly WorkflowRun[];
  readonly jobs: ReadonlyMap<number, readonly WorkflowJob[]>;
}

/**
 * The runs and jobs the decision needs. The query is scoped to `docker.yml`,
 * `develop`, `push` and `status=success`, and `head_sha` must be the full SHA
 * (a short one returns nothing). Jobs are fetched per returned run because the
 * list endpoint does not include them, and pinned to the run's own attempt so a
 * rerun between the two calls cannot substitute another attempt's `verify`.
 */
export function lookupVerifiedRun(input: { readonly repository: string; readonly sha: string }): LookupResult {
  const deadline = Date.now() + LOOKUP_BUDGET_MS;
  const page = ghApi<RunPage>(
    `repos/${input.repository}/actions/workflows/docker.yml/runs?head_sha=${input.sha}&branch=develop&event=push&status=success&per_page=100`,
    deadline,
  );
  const runs = page.workflow_runs ?? [];
  const jobs = new Map<number, readonly WorkflowJob[]>();
  for (const run of runs) {
    if (!Number.isInteger(run.run_attempt) || run.run_attempt < 1) {
      continue;
    }
    const jobPage = ghApi<JobPage>(
      `repos/${input.repository}/actions/runs/${String(run.id)}/attempts/${String(run.run_attempt)}/jobs?per_page=100`,
      deadline,
    );
    jobs.set(run.id, jobPage.jobs ?? []);
  }
  return { runs, jobs };
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll(/\s+/g, ' ').trim();
}

/** The CLI: look up, decide, log, and write the step outputs. Never throws. */
export function run(
  env: NodeJS.ProcessEnv = process.env,
  lookup: (input: { readonly repository: string; readonly sha: string }) => LookupResult = lookupVerifiedRun,
  now: Date = new Date(),
): SkipDecision {
  const sha = env.GITHUB_SHA ?? '';
  const repository = env.GITHUB_REPOSITORY ?? '';
  const isMainPush = env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main';
  let result: LookupResult | undefined;
  let error: unknown;
  try {
    if (repository === '') {
      throw new Error('GITHUB_REPOSITORY is not set');
    }
    result = lookup({ repository, sha });
  } catch (lookupError) {
    error = lookupError;
  }
  const input: SkipInput = { sha, isMainPush, now, error, ...result };
  // The lookup runs on every event so the token permission and the API call are
  // exercised before a release; only a push to main lets it take effect.
  const wouldSkip = decideSkip({ ...input, isMainPush: true });
  const decision: SkipDecision = isMainPush ? wouldSkip : { skip: false, reason: wouldSkip.reason };
  const evidence = wouldSkip.run === undefined ? '' : ` (${wouldSkip.run.url})`;
  console.log(
    `[skip-verify] ${isMainPush ? 'skip' : 'not main, would skip'}=${String(wouldSkip.skip)}: ${wouldSkip.reason}${evidence}`,
  );
  const output = env.GITHUB_OUTPUT;
  if (output !== undefined && output !== '') {
    appendFileSync(
      output,
      `skip=${String(decision.skip)}\nreason=${decision.reason}\nrun_id=${decision.run === undefined ? '' : String(decision.run.id)}\nrun_url=${decision.run?.url ?? ''}\n`,
    );
  }
  return decision;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run();
}
