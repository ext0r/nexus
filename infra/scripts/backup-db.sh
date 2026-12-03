#!/usr/bin/env bash
set -euo pipefail

# Nexus encrypted PostgreSQL / TimescaleDB backup template.
# Required environment variables:
#   BACKUP_DIR, POSTGRES_USER, POSTGRES_DB, RESTIC_REPOSITORY, RESTIC_PASSWORD

: "${BACKUP_DIR:=/var/backups/nexus}"
: "${POSTGRES_USER:=nexus}"
: "${POSTGRES_DB:=nexus}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP_FILE="${BACKUP_DIR}/nexus-${TIMESTAMP}.dump"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

docker exec nexus-timescaledb pg_dump \
  -U "${POSTGRES_USER}" \
  -d "${POSTGRES_DB}" \
  -Fc \
  > "${DUMP_FILE}"

if [[ -n "${RESTIC_REPOSITORY:-}" ]]; then
  restic backup "${DUMP_FILE}"
  restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
fi

# Keep local staging dumps minimal
find "${BACKUP_DIR}" -name "nexus-*.dump" -mtime +3 -delete
