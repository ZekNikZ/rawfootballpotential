#!/bin/sh
# Periodic pg_dump with local retention and an optional S3 copy.
#   backup.sh          loop forever (container default)
#   backup.sh once     single backup, e.g. `docker compose run --rm backup once`
# Restore: pg_restore --clean --if-exists -d "$DATABASE_URL" rfp-YYYYMMDD-HHMM.dump
# Use the pg_restore of this image (postgres:18-alpine): older versions cannot read the archive. Needs about 140 MB of memory.
set -eu

run_backup() {
  # Partial dumps left by an interrupted backup (e.g. a full disk). Only old ones: a backup may be running right now
  # (the deploy's `once` can overlap the daily loop).
  find /backups -name 'rfp-*.dump.tmp' -mmin +360 -delete || return 1

  f="/backups/rfp-$(date +%Y%m%d-%H%M).dump"
  # Explicit checks here and below: `run_backup || ...` in the loop turns off `set -e` inside this function, so a failed pg_dump
  # would otherwise be renamed to a real .dump and reported as ok.
  # zstd is about twice as fast as the default gzip here. `long` also finds repeats up to 128 MB back: raw_payload
  # keeps many nearly identical copies of the same response, so the dump gets much smaller.
  start=$(date +%s)
  if ! pg_dump -Fc --compress=zstd:level=3,long -f "$f.tmp"; then
    rm -f "$f.tmp"
    echo "pg_dump failed" >&2
    return 1
  fi
  mv "$f.tmp" "$f" || return 1
  echo "backup ok: $f ($(du -h "$f" | cut -f1), dump took $(($(date +%s) - start)) s)"

  failed=0
  if [ -n "${S3_BUCKET:-}" ]; then
    endpoint=""
    [ -n "${S3_ENDPOINT_URL:-}" ] && endpoint="--endpoint-url $S3_ENDPOINT_URL"
    start=$(date +%s)
    # shellcheck disable=SC2086
    if aws s3 cp $endpoint "$f" "s3://$S3_BUCKET/${S3_PREFIX:-}$(basename "$f")" --only-show-errors; then
      echo "uploaded: s3://$S3_BUCKET/${S3_PREFIX:-}$(basename "$f") (took $(($(date +%s) - start)) s)"
    else
      echo "S3 upload failed (the local dump is kept)" >&2
      failed=1 # still prune below, or a long S3 outage would fill the disk
    fi
    # Remote retention is handled by a bucket lifecycle rule, not here.
  fi

  find /backups -name 'rfp-*.dump' -mtime +"${BACKUP_RETENTION_DAYS:-14}" -delete || return 1
  return "$failed"
}

if [ "${1:-}" = "once" ]; then
  run_backup
  exit 0
fi

while true; do
  run_backup || echo "backup FAILED" >&2
  sleep "${BACKUP_INTERVAL_SECONDS:-86400}"
done
