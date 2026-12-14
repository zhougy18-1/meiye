#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
# Client credentials live in a root-readable MySQL defaults file, outside Git.
: "${MYSQL_DEFAULTS_FILE:?Set MYSQL_DEFAULTS_FILE to a private client options file}"
: "${DATABASE_NAME:?Set DATABASE_NAME}"
: "${BACKUP_DIR:?Set BACKUP_DIR}"
: "${BACKUP_RECIPIENT_CERT:?Set BACKUP_RECIPIENT_CERT to the public recovery certificate}"
[[ "$DATABASE_NAME" =~ ^[A-Za-z0-9_]+$ ]] || { echo 'Invalid database name' >&2; exit 1; }
[[ -f "$MYSQL_DEFAULTS_FILE" ]] || { echo 'Missing MySQL client options file' >&2; exit 1; }
[[ -f "$BACKUP_RECIPIENT_CERT" ]] || { echo 'Missing backup recipient certificate' >&2; exit 1; }
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
tmp=$(mktemp "$BACKUP_DIR/.snapshot.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
stamp=$(date -u +%Y%m%dT%H%M%SZ)
destination="$BACKUP_DIR/${DATABASE_NAME}-${stamp}-$$.sql.gz.p7m"
dump_help=$(mysqldump --help)
# MySQL 8 clients otherwise query an information_schema table absent in MariaDB.
dump_database() {
  if [[ "$dump_help" == *--column-statistics* ]]; then
    mysqldump --defaults-extra-file="$MYSQL_DEFAULTS_FILE" --column-statistics=0 --single-transaction --quick --no-tablespaces --routines --triggers --events "$DATABASE_NAME"
  else
    mysqldump --defaults-extra-file="$MYSQL_DEFAULTS_FILE" --single-transaction --quick --no-tablespaces --routines --triggers --events "$DATABASE_NAME"
  fi
}
dump_database | gzip -c | openssl cms -encrypt -binary -aes256 -outform DER "$BACKUP_RECIPIENT_CERT" > "$tmp"
openssl cms -cmsout -inform DER -in "$tmp" -noout
mv "$tmp" "$destination"
echo "$destination"
