---
name: deploy-and-operate
description: How RFP is built, released, deployed on the homelab server and kept up to date; answers "how do I deploy / roll back / back up / upgrade / check it is healthy" questions. Use for any deployment, release, server or operations question.
---

# Deploying and operating RFP

See `docs/deploy-runner.md` for platform setup and `docs/cutover.md` for moving the database.

## How a change reaches production

1. Run `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, and `pnpm test` before opening a PR.
2. **Release images** publishes the five GHCR images. A successful run on main
   triggers **Homelab deploy** on the `homelab-apps` runner with the full commit SHA.
3. The platform decrypts `secrets.sops.env`, backs up the database before updates,
   pulls images, and runs Compose with `--no-build`. It checks `/api/healthz` through
   the edge network and restores the previous deployment configuration if needed.
4. Verify `https://rawfootballpotential.com/api/healthz` and Admin → Jobs. For manual
   deploys or rollback, dispatch **Homelab deploy** with an image tag.

## What needs extra care

- **Migration:** take a backup first: `docker compose run --rm backup once`. Migrations are additive on purpose, so the previous images still run against the new schema.
- **Derive change** (`DERIVE_VERSION` bumped): the first start after deploy re-derives; watch Admin -> Jobs.
- **Changed record definition:** bump that record's `version` in the catalog; the cache key includes it, so old answers stop matching on deploy and the API pre-warms the new ones at startup. No recompute needed.
- **Rollback:** dispatch **Homelab deploy** with the previous working tag. Database migrations remain applied.

## One-off commands in production

```sh
docker compose run --rm ingest node dist/cli.js derive            # also: sync --season <id>, nfl-reference, espn <bundle>
docker compose run --rm -it api node dist/create-owner.js --email <e> --name "<n>"
docker compose run --rm api node dist/show-record.js <record-id> [--league dynasty] [key=value ...]   # read-only, prints top rows
docker compose run --rm api node dist/sweep-records.js [id-prefix]                                   # every record x filters, no failures expected
docker compose run --rm backup once
docker compose logs -f api ingest
```

## Background jobs (TZ America/New_York)

`live` every 5 min in NFL windows (Matchups page only); `daily` 05:00 (player dump once a day, rosters, transactions, picks,
draft); `nfl-reference` 05:30; `season-rollover` 07:00 (finds a new Sleeper season by itself); `finalize` Tue/Wed 06:00
(completes the week, recomputes derived data, bumps `data_version`, warms the cache); backups every 24 h to `./backups`
(14 days) plus S3 if set.

## Server notes

- The runner and the servers are firewalled from the dev machine: do not try SSH. Read the run log (`gh run view <id> --log-failed`) and give
  the owner the exact command to run there. To test decryption on the runner (the deployer owns the key and the file, so the redirect must run
  as it; the key path is in homelab-config's `docs/apps-platform.md`):
  `sudo -u homelab-deployer env SOPS_AGE_KEY_FILE=<key> bash -c 'sops -d --input-type dotenv --output-type dotenv "$1" >/dev/null' _ <checkout>/secrets.sops.env && echo ok`.
- The stack lives in `/opt/apps/rfp`. For operations that need the edge network,
  use `docker compose -p rfp -f compose.yaml -f compose.homelab.yaml`.
- Production uses shared Postgres 18 at `postgres:5432` on the external `db`
  network. Local development uses its own database via `docker compose up -d db`.
- Manage production settings in `secrets.sops.env`. Off-machine backups use the
  configured S3 and AWS settings.

## Answering the owner

Say concretely which case above applies, give the exact commands, and name what to look at to confirm (healthz, the Jobs
page, the record page). If you have not verified something against the actual server, say so.
