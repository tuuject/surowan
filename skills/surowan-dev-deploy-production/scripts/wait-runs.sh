#!/usr/bin/env bash
# Usage: wait-runs.sh <branch> <sha> [owner/repo]
#
# Waits for every push-triggered workflow run of <sha> on <branch> to finish,
# then prints one line per run plus each run's failed jobs. Exit codes:
#   0    every run concluded success
#   1    at least one run failed, was cancelled, or otherwise did not succeed
#   2    no Docker run was registered for the commit in time
#   124  the runs did not finish before the deadline
#
# WAIT_RUNS_REGISTER_TIMEOUT (seconds, default 300) bounds the wait for the runs
# to appear; WAIT_RUNS_TIMEOUT (seconds, default 3600) bounds the whole wait.
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "usage: $0 <branch> <sha> [owner/repo]" >&2
  exit 64
fi
branch=$1
sha=$2
repo=${3:-tuuject/surowan}
register_deadline=$((SECONDS + ${WAIT_RUNS_REGISTER_TIMEOUT:-300}))
deadline=$((SECONDS + ${WAIT_RUNS_TIMEOUT:-3600}))

# The waits below treat a failed query as "not yet", so check auth up front
# rather than spending the whole timeout on a CLI that cannot read runs.
gh auth status --hostname github.com > /dev/null

runs() {
  gh run list --repo "$repo" --branch "$branch" --event push --commit "$sha" --limit 50 \
    --json databaseId,workflowName,status,conclusion,url "$@"
}

# Docker runs on every push to main and develop, so its run marks the push as
# registered. The other workflows of the same push are created alongside it.
until [ "$(runs --jq '[.[] | select(.workflowName == "Docker")] | length')" -gt 0 ]; do
  if [ "$SECONDS" -ge "$register_deadline" ]; then
    echo "no Docker run registered for $sha on $branch" >&2
    exit 2
  fi
  sleep 10
done
sleep 10

until [ "$(runs --jq '[.[] | select(.status != "completed")] | length')" -eq 0 ]; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "runs for $sha on $branch still unfinished:" >&2
    runs --jq '.[] | select(.status != "completed") | "\(.workflowName)\t\(.status)\t\(.url)"' >&2
    exit 124
  fi
  sleep 30
done

status=0
while IFS=$'\t' read -r id name conclusion url; do
  printf '%s\t%s\t%s\n' "$name" "$conclusion" "$url"
  if [ "$conclusion" != success ]; then
    status=1
    gh run view "$id" --repo "$repo" --json jobs \
      --jq '.jobs[] | select(.conclusion != "success" and .conclusion != "skipped") | "  job \(.databaseId)\t\(.name)\t\(.conclusion)"'
  fi
done < <(runs --jq '.[] | "\(.databaseId)\t\(.workflowName)\t\(.conclusion)\t\(.url)"')
exit "$status"
