# Homelab deployment

RFP deploys to the public apps host under `/opt/apps/rfp`. Register the repository runner
with the `homelab-apps` label and follow the runner, edge network, and deployer setup in
the private homelab-config `docs/apps-platform.md`. Configure an explicit Cloudflare
Tunnel route for `rawfootballpotential.com` to the public edge listener.

## First deploy

1. Provision the RFP role and a database it owns on shared Postgres 18. The public
   apps host must have the external Docker network `db` with Postgres reachable at
   `postgres:5432`. Follow [the cutover runbook](cutover.md) to move existing data.
2. On a trusted machine, copy `secrets.sops.env.example` to `secrets.sops.env`.
   Replace every placeholder. Carry over `POSTGRES_USER`, `POSTGRES_PASSWORD`,
   `POSTGRES_DB`, and `BETTER_AUTH_SECRET` from the current deployment, and set
   `PUBLIC_URL=https://rawfootballpotential.com`. Use the defaults in `.env.example`
   where appropriate and leave unused S3 settings empty. The database password must
   be safe for interpolation in a PostgreSQL URL.
3. Run `sops encrypt --in-place secrets.sops.env` and commit the encrypted file.
   The checked-in ciphertext contains placeholders and must be replaced before
   enabling production deployment. The apps public recipient is configured in
   `.sops.yaml`. The deployer decrypts the file into the deployed `.env`.
4. Complete the database cutover and tunnel setup before approving the first run in
   the GitHub `production` environment.

## Releases, rollback and teardown

A successful **Release images** run on `main` deploys its full commit SHA.
Use **Homelab deploy** with a tag for a manual deploy or to roll back to a known-good
image. The workflow runs on `[self-hosted, homelab-apps]` and supplies `GITHUB_TOKEN`
for GHCR. The platform runs the backup hook before updates, pulls images, starts the
stack with `--no-build`, and checks `web:80/api/healthz` for up to 300 seconds.
An unhealthy update restores the previous Compose files and environment when available.
Database migrations remain applied after a rollback.

**Homelab teardown** stops the stack and archives the app directory. Its optional
volume removal applies to app-managed Compose volumes. The shared database is
managed separately. Set `BACKUP_DIR=./backups` for the default bind mount inside
the app directory. Backups can also be copied to S3.

## Local development

Copy `.env.example` to `.env`, then run `docker compose up -d db`.
Docker Compose 2.24.4 or later loads `docker-compose.override.yml` automatically
and starts a dedicated local Postgres 18 on `127.0.0.1:5432`. The platform loads
the base Compose file and its generated edge override explicitly.
