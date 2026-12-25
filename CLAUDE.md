# Raw Football Potential (RFP)

Fantasy-football league history and records site (two leagues: `redraft`, `dynasty`). Owner: Matthew. Design and definitions:
`docs/records-architecture.md`, the source of truth (section 2 fixes semantics, 3.11.3 defines the "additional" records, 3.11.4 the ESPN
importer). System map, which version to bump, gotchas: `docs/maintenance.md`. Runbook: `docs/cutover.md`. Open work: `docs/TODO_TASKS.md`
(keep it current).

## Layout

pnpm 11 workspaces + Turborepo, Node 24, TypeScript strict, ESM.

- `packages/core`: pure compute, no I/O (lineups, medians, streaks, brackets, tenure), **the record catalog** (`src/records/catalog.ts`,
  `catalog-extra.ts`), zod schemas
- `packages/db`: Drizzle schema (`src/schema/*`), `migrations/`, the `rec_*` SQL views the records read
- `apps/ingest`: worker (pg-boss jobs), Sleeper sync, ESPN importer, NFL reference (nflverse), **derive** (`src/derive/derive.ts`)
- `apps/api`: Fastify API, record engines (`src/records/engines/*`), better-auth admin
- `apps/web`: React 19 / Mantine 9 / React Router / TanStack Query; browser smoke test in `scripts/smoke.ts`
- `apps/scraper`: desktop-only ESPN scraper (headed Chrome, manual login); not deployed
- `infra`: Dockerfile (targets migrate/api/ingest/web/backup), Caddy config
- `evals`: tests for this file and the skills; run `node evals/run.mjs` after changing either

Data flow: sources -> `raw_payload` (every response cached) -> normalize -> canonical tables -> **derive** (`team_week_stats`, `game_result`,
`team_season_week`, `player_tenure`, trophies) -> `data_version` bump -> records read `rec_*` views -> `record_cache`, keyed by (record, params,
`RecordDef.version`, data versions of the seasons read).

## Commands

```sh
pnpm gate                              # the full gate: lint, typecheck, format:check, test, db:check (prints failures only)
pnpm db:generate                       # new migration after a schema change (then pnpm db:migrate)
pnpm --filter @rfp/api show-record <record-id>   # print a record's rows from the dev DB
pnpm --filter @rfp/api sweep-records             # run every record x common params; must finish with no failures
pnpm ingest <command>                  # derive | sync | nfl-reference | espn <bundle> | all | export-config | import-config <file> ...
pnpm admin:create-owner                # first admin account
pnpm --filter @rfp/web smoke           # browser smoke (needs the stack running)
```

Dev DB: Postgres in docker (`docker compose up -d db`, `127.0.0.1:5432`); `.env` at the repo root has `DATABASE_URL`, which the
db, ingest and API tests also need (each creates and drops its own databases on that server). New machine: `docs/maintenance.md` section 4.

## Hard rules

- **Never print, log or commit secrets** (`.env`: `BETTER_AUTH_SECRET`, DB passwords, S3 keys). Check `git diff` before committing.
- Mongo is gone from the code; do not reintroduce it.
- **Sleeper politeness:** well under 1000 calls/min, `players/nfl` at most once a day, cache every response in `raw_payload`.
- **Do not guess record semantics.** If a case changes what a record shows (ties, byes, two-week games, playoffs,
  which manager gets credit), stop and ask the owner **before editing any file**; picking defaults and listing them afterwards is
  guessing. Then write the decision into the doc (section 3.11.3) and the record's description.
- **Changing a record's definition, query or output means bumping its `version` in the catalog** (every record on a changed engine), or deployed
  servers keep serving cached answers. Derive changes bump `DERIVE_VERSION`.
- Every record needs a description (a test enforces it).
- Smallest change when something does not work; note deviations in the doc.
- Work on a branch; commit/push/PR only when asked. Never push to `main` directly. Never force-push.
- Commit trailers: `Co-Authored-By: <current model> <noreply@anthropic.com>` and the `Claude-Session:` line from the system reminder.
- TypeScript strict; zod at boundaries; keep `.prettierrc` style (LF); no `any` without a comment.
- Finish every change with the checks actually run, and report failures honestly.

## Settled decisions (details in the doc and `docs/cutover.md` section 9)

- Records show a franchise's **current manager**; single-season/single-event rows show that season's team and manager;
  heatmap/profile/trophies/picks use the current manager.
- Ties share a rank position. Per-season streaks (cross-season streaks are not built).
- ESPN 2020 playoff weeks 14-15 are **one two-week game** (`matchup.span_weeks = 2`): counted for W-L, PF/PA,
  standings, placements, head-to-head; **excluded** from single-game and lineup records. 2020 has nine teams.
- Admin corrections (score, game type, placement) are refused for ESPN seasons (they re-import from a bundle).
- Dynasty 2025 PF differs from Sleeper totals by 0-3.5 per team; unexplained, accepted.

## Production and environment

- **A merge to `main` deploys** to https://rawfootballpotential.com (unless it touches only `docs/`, `.claude/` or `*.md`; such a merge does not retry a failed release, re-run that): Release images -> Homelab
  deploy, with a backup first and automatic rollback if unhealthy. Migrations run first and are never reversed. Use the `pre-merge-gate`
  skill before any PR or merge.
- Version History is data (`site_config.changelog`), added through a migration or the admin.
- Emojis come from a bundled Twemoji font (credit line in the nav; keep it).
- The Linux dev VM has no `rg`, `jq` or `psql`; `node` may need nvm's bin directory on PATH.
- The other dev machine is Windows + Git Bash: no python or pkill, big heredocs fail (use the Write tool), Playwright needs the
  installed Chrome. More in `docs/maintenance.md` section 4.
- Still owed to the owner: a copy of the ESPN bundles in the S3 bucket (git-ignored, the only archive); see `docs/TODO_TASKS.md`.
