#!/usr/bin/env bash
# Waits for a merge commit's Release images and Homelab deploy runs, then checks the live site. Takes 3-8 minutes, so run
# it in the background and keep working: `bash .claude/skills/post-deploy-verify/wait-deploy.sh [merge-sha]`.
# Exits non-zero as soon as a run fails. Default commit: the tip of origin/main.
set -euo pipefail

sha=$(git rev-parse "${1:-origin/main}")
echo "commit $sha"

wait_run() { # workflow file
  local id=""
  for _ in $(seq 40); do
    id=$(gh run list --workflow "$1" --commit "$sha" --limit 1 --json databaseId --jq '.[0].databaseId // empty')
    [ -n "$id" ] && break
    sleep 3
  done
  [ -n "$id" ] || { echo "$1: no run for this commit after 2 minutes" >&2; return 1; }
  if ! gh run watch "$id" --exit-status --interval 10 >/dev/null; then
    echo "$1: run $id FAILED (gh run view $id --log-failed)" >&2
    return 1
  fi
  echo "$1: run $id ok"
}

wait_run release.yml
wait_run deploy.yml
curl -fsS -m 20 https://rawfootballpotential.com/api/healthz
echo
