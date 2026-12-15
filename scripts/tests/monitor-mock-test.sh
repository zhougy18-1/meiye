#!/usr/bin/env bash
set -Eeuo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/bin" "$scratch/backups"
cat > "$scratch/bin/curl" <<'MOCK'
#!/bin/sh
exit "${MOCK_CURL_EXIT:-0}"
MOCK
chmod +x "$scratch/bin/curl"
touch "$scratch/backups/isolated_test-example.sql.gz.p7m"
monitor="$(cd "$(dirname "$0")/.." && pwd)/monitor-store.sh"
export PATH="$scratch/bin:$PATH" HEALTH_URL=http://127.0.0.1:1/api/health BACKUP_DIR="$scratch/backups" DATABASE_NAME=isolated_test ALERT_MODE=mock ALERT_MOCK_FILE="$scratch/alerts"
"$monitor"
[[ ! -e "$ALERT_MOCK_FILE" ]]
if MOCK_CURL_EXIT=7 "$monitor"; then echo 'Expected health failure' >&2; exit 1; fi
grep -q 'health=failed backup=ok' "$ALERT_MOCK_FILE"
BACKUP_DIR="$scratch/missing"; export BACKUP_DIR
if "$monitor"; then echo 'Expected backup failure' >&2; exit 1; fi
grep -q 'health=ok backup=failed' "$ALERT_MOCK_FILE"
[[ $(wc -l < "$ALERT_MOCK_FILE") -eq 2 ]]
echo 'Mock alerts: 2 expected events; no external delivery'
