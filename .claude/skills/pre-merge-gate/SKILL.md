---
name: pre-merge-gate
description: The checks to run, and the PR/merge routine, before anything reaches main on RFP (a merge to main deploys to production). Use before opening or merging any PR.
---

# Before merging (a merge to `main` deploys to production)

1. Work on a branch from an up-to-date `main`; never push to `main` directly; never force-push.
2. The gate, all must pass (CI runs the same on GitHub-hosted runners):

   ```sh
   pnpm gate   # lint, typecheck, format:check, test, db:check side by side
   ```

   (`npx prettier --write <files>` fixes format. Tests need the dev Postgres container running.)

3. By change type:
   - record added/changed -> `add-metric` skill (+ `record-verifier` agent), `pnpm --filter @rfp/api sweep-records`;
   - schema/view change -> `db-migration` skill;
   - UI change -> run the API + web dev servers and `PW_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" pnpm --filter @rfp/web smoke`;
     look at the page in a real browser (screenshots with Playwright `channel: "chrome"`);
   - Dockerfile/compose/Caddyfile -> build the image or `caddy validate` (`MSYS_NO_PATHCONV=1 docker run --rm -v "$PWD/infra/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile`);
   - new `.env` variable -> add it to `.env.example`, `docker-compose.yml`, and `secrets.sops.env.example`, and tell the owner to add the value with `sops secrets.sops.env` **before** merging.
4. Commit with the trailers from the session's attribution reminder. Push over SSH: HTTPS pushes fail (git has no credentials, and the `gh`
   token may not touch workflow files), so run `git remote set-url --push origin git@github.com:ZekNikZ/rawfootballpotential.git` once, then push.
   Open the PR after the push worked, with `gh pr create`; CI takes about 2 minutes. Wait for it with
   `gh pr checks <n> --watch --fail-fast` **as a background command** (or your harness's PR watcher) and keep working.
5. Merge only when asked, and only after the checks have passed: if they are pending, wait first (`gh pr merge <n> --merge`). Then run
   `bash .claude/skills/post-deploy-verify/wait-deploy.sh <merge-sha>` **as a background command** (Release images + Deploy take 3-8 minutes;
   never block on them in the foreground or poll by hand, and do not batch other tool calls behind the wait), then `post-deploy-verify`. A red Deploy has rolled back automatically.
6. Update `docs/TODO_TASKS.md`, `CLAUDE.md` and the skills if the change affects them (`docs-keeper` agent).
7. User-visible release? -> `changelog-entry` skill.

Hard rules: no secrets in commits or output; Mongo read-only; Sleeper politeness; ask before guessing what a record means.
