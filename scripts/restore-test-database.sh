#!/usr/bin/env bash
set -Eeuo pipefail
: "${MYSQL_DEFAULTS_FILE:?Set MYSQL_DEFAULTS_FILE to a private client options file}"
: "${TEST_DATABASE_NAME:?Set TEST_DATABASE_NAME}"
[[ "$TEST_DATABASE_NAME" =~ ^[A-Za-z0-9_]*test[A-Za-z0-9_]*$ ]] || { echo 'Refusing: target name must contain test' >&2; exit 1; }
[[ $# -eq 1 && -f "$1" && "$1" == *.p7m ]] || { echo "Usage: $0 signed-snapshot.sql.gz.p7m" >&2; exit 1; }
umask 077
tmp=$(mktemp)
encrypted=$(mktemp)
trap 'rm -f "$tmp" "$encrypted"' EXIT
: "${BACKUP_RECIPIENT_CERT:?Set BACKUP_RECIPIENT_CERT}" "${BACKUP_PRIVATE_KEY:?Set BACKUP_PRIVATE_KEY}" "${BACKUP_VERIFY_CERT:?Set BACKUP_VERIFY_CERT to a trusted pinned signer certificate}"
# Do not trust any embedded certificate: select only the configured signer.
openssl cms -verify -binary -inform DER -in "$1" -nointern -certfile "$BACKUP_VERIFY_CERT" -noverify -out "$encrypted"
openssl cms -decrypt -binary -inform DER -in "$encrypted" -recip "$BACKUP_RECIPIENT_CERT" -inkey "$BACKUP_PRIVATE_KEY" -out "$tmp"
gzip -t "$tmp"
# This helper creates a fresh test database; it never drops or overwrites one.
mysql --defaults-extra-file="$MYSQL_DEFAULTS_FILE" -e "CREATE DATABASE \`$TEST_DATABASE_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
gzip -dc "$tmp" | mysql --defaults-extra-file="$MYSQL_DEFAULTS_FILE" "$TEST_DATABASE_NAME"
echo "Restored into $TEST_DATABASE_NAME"
