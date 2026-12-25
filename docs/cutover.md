# Cutover notes and instructions

Written at the end of the rewrite (2026-10-07), for the owner doing the cutover. Everything here was checked against the
code on the `rewrite` branch (commit hashes at the end). Design and definitions are in
[`records-architecture.md`](records-architecture.md); the legacy-vs-new comparison is in
[`m4-parity-report.md`](m4-parity-report.md).

## 0. Reminders (do these, they are easy to forget)

1. **Copy the ESPN bundles to the S3 bucket.** `apps/scraper/bundles/redraft-2020.json.gz` and `redraft-2021.json.gz` are the
   only archive of the ESPN data (ESPN may stop serving past seasons) and the folder is git-ignored. The discovery
   recordings (`discovery-*.json.gz`) are optional. The bundles are also stored verbatim in the database's `raw_payload`
   table, so a database backup holds them too, but keep the files.
2. **Emojis** are rendered with a bundled font (Twemoji, `twemoji-colr-font`, credited in the navigation) so they look the same on
   every device; Windows' own font lacks newer ones such as the tombstone. Glance at the record filters (🏈 All, 🏆 Playoffs,
   💩 Toilet Bowl, 🏅 Postseason) and the trophy cabinet on a phone and a Mac if you can. Keycap emojis such as 1️⃣ are not in
   the font and fall back to the system.

## 1. What is built

| Milestone | What                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------ |
| M0-M1     | monorepo, Drizzle schema and migrations (0000-0007), `rec_*` views                                     |
| M2        | pure compute (optimal lineups, medians, results, streaks, brackets, tenure, retention)                 |
| M3        | Sleeper ingest, derive, NFL reference (nflverse), pg-boss jobs, the one-time Mongo migration           |
| M4        | record engine and API, parity harness                                                                  |
| M5, M7    | public site (records, franchises, trophies, standings, live matchups, teams, rosters, transactions...) |
| M6        | better-auth, invite-only admin (config, corrections, thresholds, players, jobs, import, users, audit)  |
| M8        | the remaining doc 4.5 records: 140 records in all (144 after the point-differential records)           |
| M9        | ESPN scraper (desktop) and importer; 2020 and 2021 imported from real bundles                          |

Tests: core 74, db 2, ingest 44, api 193, scraper 8, web 5; lint, typecheck and `prettier --check` are clean. CI
(`.github/workflows/ci.yml`) runs lint, typecheck, migrations on an empty database, `drizzle-kit check` and the tests.

## 2. Prepare the homelab deployment

Follow [the runner guide](deploy-runner.md) to register the runner, prepare encrypted
settings, and configure the public edge and tunnel route. Hold the first deployment
until the shared database is ready. Local development still uses its dedicated
Postgres via `docker compose up -d db`.

## 3. Move the existing production database

Provision an empty database owned by the dedicated RFP login role on shared Postgres 18. Preserve the existing app role name and credentials in the encrypted settings.
The checked-in SQL migrations require no superuser-only statements.

1. Stop the old API and ingest worker to freeze writers. Keep the old database and
   take a final custom-format dump using its Compose project and environment.
2. Restore as the RFP role from a trusted client with access to shared Postgres.
   The restore preserves data, auth accounts, and Drizzle migration history.

   ```sh
   # In the old app directory, with POSTGRES_USER and POSTGRES_DB set in your shell.
   docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > rfp-cutover.dump

   # On a client attached to the db network, authenticate via a protected PGPASSFILE.
   pg_restore -h postgres -p 5432 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
     --no-owner --no-acl --single-transaction --exit-on-error rfp-cutover.dump
   ```

3. Confirm the restore succeeded and preserve the dump outside the app directory.
   Keep the old database available for rollback. If reverting after accepting
   writes on shared Postgres, reconcile those writes before reopening the old app.

## 4. Deploy

After Release images succeeds on main, approve **Homelab deploy** or dispatch it
with the full commit SHA. The first deploy skips the pre-deploy backup. The migrate
container completes before the API and ingest worker start. Prepare the custom-domain
tunnel route and switch traffic after validating health and the restored data.

## 5. First start

1. `docker compose ps`: `api`, `ingest`, `web` and `backup` should be up; `migrate` exited 0. `curl https://<domain>/api/healthz`
   should report the database and the last `daily` / `finalize` runs (UptimeRobot can watch this URL).
2. **Create the owner account** (there is no sign-up). In the API image:
   `docker compose run --rm -it api node dist/create-owner.js --email you@example.com --name "Your Name"`
   (it asks for a password of at least 12 characters, not echoed; or set `ADMIN_PASSWORD` for the one command).
3. Sign in at `/admin/login`. Invite other admins from Users (the invite is a one-time link you share; nothing is emailed).
4. Admin → Jobs → run **daily**, then **recompute** for one season, and check the run appears with a success status.
5. Admin → Import: if ESPN bundles still need to be imported, upload `redraft-2021.json.gz` and `redraft-2020.json.gz`
   (150 MB limit); the worker normalizes them and the run, with its report, appears under Jobs.
6. Admin → Players: the unmatched-player queue should be empty (the 2020 and 2021 bundles matched every player).

## 6. Verify before switching traffic (manual checklist)

Compare against the legacy site (still live on the old server) where it makes sense; expected differences are listed in
section 9.

Verify through the public edge using the configured hostname. Check the restored data before switching public traffic.

- [ ] **Home** for both leagues: season snapshot, blog posts, Version History opens once per new version.
- [ ] **Records**: Overall, Single Season and Managers for both leagues. Try the Time (scope) filter, the median filter, a
      season, the franchise and opponent filters, "1/S" (one per season) and paging. Filters are in the URL, so a copied link
      reproduces the view. Spot-check a handful of numbers against the legacy site.
- [ ] **New records** (the doc 4.5 list): Luck and Regret, Projections, NFL Byes and Inactives, Pickups and Trades, Players,
      Draft, Rivalries, Droughts and Dynasties. Read the one-line description under each picker; the definitions that were
      open are written up in doc section 3.11.3.
- [ ] **Franchise pages** (heatmap, profile, trophy cabinet): they use the franchise's current manager.
- [ ] **Season pages** for every season of both leagues: Standings (week picker), Matchups (live badge in season,
      lineups, "2-week game" badge in 2020 weeks 14-15), Teams and Rosters, Transactions (filters), Draft, and Future Picks
      for dynasty.
- [ ] **2020 and 2021 (ESPN)**: lineups, transactions and drafts exist; 2020's playoff weeks are two-week games with no
      lineups; 2020 has nine teams (one team has no game each week).
- [ ] **Admin**: sign-in, invite and accept, a score correction with a reason (and its undo), thresholds, record settings
      (hide / feature a record), the unmatched-player queue, jobs, the audit log, user disable / role change, password reset.
- [ ] **Phone and dark mode**: no sideways page scroll, tables scroll inside their own frame.
- [ ] **Emojis** (reminder 2 above).
- [ ] **Backups**: `docker compose run --rm backup once`, confirm the dump in `./backups` and, if configured, in the bucket;
      try a restore into a scratch database (`pg_restore --clean --if-exists -d <url> <dump>`, with the pg_restore of `postgres:18-alpine`).
- [ ] **Uptime** monitor on `/api/healthz`.

## 7. After the cutover

Confirm HTTPS and `/api/healthz` from outside the homelab. Watch Admin → Jobs through
the next `daily` and `finalize` runs and confirm a fresh backup. Retain the old
database and final dump until the migration has been verified.

## 8. Running it: what happens on its own

| Job               | When                            | What                                                                                                                                 |
| ----------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `live`            | every 5 min in NFL game windows | current week's scores for the Matchups page only (records never read live data)                                                      |
| `daily`           | 05:00                           | player dump (at most once a day), rosters, transactions, picks, draft, team names; then deletes record-cache rows older than 30 days |
| `finalize`        | Tuesday and Wednesday 06:00     | marks the finished week complete, recomputes derived data, bumps the season's data version, warms the record cache                   |
| `nfl-reference`   | 05:30                           | nflverse schedule and weekly rosters (byes, inactives)                                                                               |
| `season-rollover` | 07:00                           | picks up a newly created Sleeper league season                                                                                       |
| backups           | every 24 h                      | `pg_dump` to `./backups` (14 days), plus S3 if configured                                                                            |

Sleeper is called politely (well under 1,000 calls a minute, the player dump at most once a day, every response cached
in `raw_payload`). A new Sleeper season needs nothing from you: the rollover job finds it. A new ESPN season would be
scraped the same way as 2020 and 2021 (`pnpm scrape:espn --year <year>` on your desktop, after adding the ids to
`apps/scraper/src/leagues.ts` and the season in the admin UI), then imported.

## 9. Known differences from the legacy site, and open items

These are decisions and findings, all written up in the docs; none is an unexplained difference.

- **Why numbers differ from the old site** (details in the parity report): the old site grouped idle playoff teams into
  fake games, counted ESPN playoff-week games that have no bracket (they are now real bracket games), scored dynasty
  2023 interceptions at today's value (the rewrite scores weeks 1-13 as played), took the hand-entered final placements
  (three seasons differed from the brackets by one adjacent pair; the brackets win), ignored medians in default streaks,
  and filled lineups greedily with today's positions (the rewrite computes the exact best lineup with each week's
  position).
- **2020's two-week playoff games** are one game with the combined score, counted for results, totals and placements and left
  out of single-game and lineup records (owner decision).
- **Dynasty 2025** points for differ from Sleeper's own roster totals by 0-3.5 per team with no effect on any result; the
  cause was never found (doc section 7). Records use the served game points.
- **Not built**: cross-season streaks (a possible later record), a TOTP second factor (optional in the design), the
  admin scoping to a league (the model has room for it).
- **Scores and scoring**: a correction (score, game type, placement) is only possible for Sleeper seasons; for ESPN seasons the
  admin refuses it with a message, because those seasons are re-imported from a bundle.
- **ESPN transactions** come from the league feed and from the player cards. Claims that did not execute (failed,
  canceled, still pending at season end) are listed and never counted.

## 10. If something goes wrong

- **Cutover rollback:** stop the new writers, account for writes made after the final dump, then restore the old route and resume the old app.
- **Bad release:** dispatch Homelab deploy with the previous working tag. Database migrations remain applied.
- **A wrong number on a record page:** every record is a plain SQL query over the `rec_*` views; `pnpm --filter @rfp/api show-record <id>`
  (and `sweep-records`) print rows from a database. A season's derived data can be rebuilt without touching sources: Admin →
  Jobs → recompute (with re-normalize, it re-reads the cached raw data and re-applies corrections).
- **Restore from backup:** `pg_restore --clean --if-exists -d <url> rfp-YYYYMMDD-HHMM.dump` (use the pg_restore of `postgres:18-alpine`; older ones cannot read it), then redeploy the known-good image through Homelab deploy.
- **Worker looks stuck:** `/api/healthz` shows the last successful `daily` and `finalize`; the Jobs page shows each run's log.
