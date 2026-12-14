#!/bin/sh
# Local checks only. A failing service is visible in systemd; no message is sent.
set -eu
: "${HEALTH_URL:?HEALTH_URL is required}"
: "${BACKUP_DIR:?BACKUP_DIR is required}"
: "${DATABASE_NAME:?DATABASE_NAME is required}"
MAX_BACKUP_MINUTES=${MAX_BACKUP_MINUTES:-1560}
case "$DATABASE_NAME" in *[!A-Za-z0-9_]*|'') echo 'Invalid database name' >&2; exit 2;; esac
case "$MAX_BACKUP_MINUTES" in *[!0-9]*|'') echo 'Invalid backup age' >&2; exit 2;; esac
failed=0
if ! curl --fail --silent --show-error --max-time 5 "$HEALTH_URL" >/dev/null; then
  echo 'Health check failed' >&2
  failed=1
fi
if [ ! -d "$BACKUP_DIR" ] || [ -z "$(find "$BACKUP_DIR" -maxdepth 1 -type f -name "$DATABASE_NAME-*.sql.gz.p7m" -mmin "-$MAX_BACKUP_MINUTES" -print -quit)" ]; then
  echo 'No recent encrypted backup found' >&2
  failed=1
fi
[ "$failed" -eq 0 ] || exit 1
echo 'Health and backup freshness checks passed'
