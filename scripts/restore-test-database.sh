#!/usr/bin/env bash
set -Eeuo pipefail
: "${MYSQL_DEFAULTS_FILE:?Set MYSQL_DEFAULTS_FILE to a private client options file}"+: "${TEST_DATABASE_NAME:?Set TEST_DATABASE_NAME}"
[[ "$TEST_DATABASE_NAME" =~ ^[A-Za-z0-9_]*test[A-Za-z0-9_]*$ ]] || { echo 'Refusing: target name must contain test' >&2; exit 1; }
[[ $# -eq 1 && -f "$1" ]] || { echo "Usage: $0 snapshot.sql.gz[.p7m]" >&2; exit 1; }
umask 077
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
if [[ "$1" == *.p7m ]]; then
  : "${BACKUP_RECIPIENT_CERT:?Set BACKUP_RECIPIENT_CERT}" "${BACKUP_PRIVATE_KEY:?Set BACKUP_PRIVATE_KEY}"
  openssl cms -decrypt -binary -inform DER -in "$1" -recip "$BACKUP_RECIPIENT_CERT" -inkey "$BACKUP_PRIVATE_KEY" -out "$tmp"
else
  cp "$1" "$tmp"
fi
gzip -t "$tmp"
# This helper creates a fresh test database; it never drops or overwrites one.
mysql --defaults-extra-file="$MYSQL_DEFAULTS_FILE" -e "CREATE DATABASE \`$TEST_DATABASE_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
gzip -dc "$tmp" | mysql --defaults-extra-file="$MYSQL_DEFAULTS_FILE" "$TEST_DATABASE_NAME"
echo "Restored into $TEST_DATABASE_NAME"
