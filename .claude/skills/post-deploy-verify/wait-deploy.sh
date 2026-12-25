#!/usr/bin/env bash
# Waits for a merge commit's Release images run and the Homelab deploy it triggered, then checks the live site. Takes 3-8
# minutes, so run it in the background: `bash .claude/skills/post-deploy-verify/wait-deploy.sh [merge-sha]`.
# Exits non-zero as soon as a run fails or is missing. Default commit: the tip of main on GitHub.
set -euo pipefail

# Ask GitHub, not the local clone: it may not have fetched the merge commit yet.
sha=$(gh api "repos/{owner}/{repo}/commits/${1:-main}" --jq .sha)
echo "commit $sha"

wait_run() { # workflow file, then the `gh run list` arguments that print the id of the wanted run; sets $id
  local workflow=$1
  shift
  id=""
  for _ in $(seq 40); do
    id=$(gh run list --workflow "$workflow" --json databaseId,displayTitle "$@")
    [ -n "$id" ] && break
    sleep "${POLL_SECONDS:-3}"
  done
  [ -n "$id" ] || { echo "$workflow: no run for this commit after 2 minutes" >&2; return 1; }
  if ! gh run watch "$id" --exit-status --interval 10 >/dev/null; then
    echo "$workflow: run $id FAILED (gh run view $id --log-failed)" >&2
    return 1
  fi
  echo "$workflow: run $id ok"
}

wait_run release.yml --commit "$sha" --event push --branch main --limit 1 --jq '.[0].databaseId // empty'
# GitHub files a workflow_run deploy under whatever main's tip is by then, so match the release named in its title.
release="release $id.$(gh api "repos/{owner}/{repo}/actions/runs/$id" --jq .run_attempt)"
wait_run deploy.yml --event workflow_run --limit 20 \
  --jq "map(select(.displayTitle | endswith(\"($release)\")))[0].databaseId // empty"
curl -fsS -m 20 https://rawfootballpotential.com/api/healthz
echo
