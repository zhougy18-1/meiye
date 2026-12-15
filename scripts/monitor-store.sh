#!/bin/sh
# Local checks only. The mock records events in a local file; no network alert is sent.
set -eu
umask 077
: "${HEALTH_URL:?HEALTH_URL is required}"
: "${BACKUP_DIR:?BACKUP_DIR is required}"
: "${DATABASE_NAME:?DATABASE_NAME is required}"
MAX_BACKUP_MINUTES=${MAX_BACKUP_MINUTES:-1560}
ALERT_MODE=${ALERT_MODE:-off}
case "$ALERT_MODE" in off) ;; mock) : "${ALERT_MOCK_FILE:?Set ALERT_MOCK_FILE for mock mode}" ;; *) echo 'Invalid alert mode' >&2; exit 2;; esac
case "$DATABASE_NAME" in *[!A-Za-z0-9_]*|'') echo 'Invalid database name' >&2; exit 2;; esac
case "$MAX_BACKUP_MINUTES" in *[!0-9]*|'') echo 'Invalid backup age' >&2; exit 2;; esac
failed=0
health=ok
backup=ok
if ! curl --fail --silent --show-error --max-time 5 "$HEALTH_URL" >/dev/null; then
  echo 'Health check failed' >&2
  health=failed
  failed=1
fi
if [ ! -d "$BACKUP_DIR" ] || [ -z "$(find "$BACKUP_DIR" -maxdepth 1 -type f -name "$DATABASE_NAME-*.sql.gz.p7m" -mmin "-$MAX_BACKUP_MINUTES" -print -quit)" ]; then
  echo 'No recent encrypted backup found' >&2
  backup=failed
  failed=1
fi
if [ "$failed" -ne 0 ]; then
  if [ "$ALERT_MODE" = mock ]; then
    # No URL, tokens, customer information, or arbitrary command are recorded.
    printf '%s health=%s backup=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$health" "$backup" >> "$ALERT_MOCK_FILE"
  fi
  exit 1
fi
echo 'Health and backup freshness checks passed'
