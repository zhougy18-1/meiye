#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
# Client credentials live in a root-readable MySQL defaults file, outside Git.
: "${MYSQL_DEFAULTS_FILE:?Set MYSQL_DEFAULTS_FILE to a private client options file}"
: "${DATABASE_NAME:?Set DATABASE_NAME}"
: "${BACKUP_DIR:?Set BACKUP_DIR}"
: "${BACKUP_RECIPIENT_CERT:?Set BACKUP_RECIPIENT_CERT to the public recovery certificate}"
: "${BACKUP_SIGN_CERT:?Set BACKUP_SIGN_CERT to the backup signer certificate}"
: "${BACKUP_SIGN_KEY:?Set BACKUP_SIGN_KEY to the backup signing private key}"
: "${BACKUP_RETENTION_DAYS:=30}"
[[ "$BACKUP_RETENTION_DAYS" =~ ^[0-9]+$ ]] || { echo 'Invalid BACKUP_RETENTION_DAYS' >&2; exit 1; }
[[ "$DATABASE_NAME" =~ ^[A-Za-z0-9_]+$ ]] || { echo 'Invalid database name' >&2; exit 1; }
[[ -f "$MYSQL_DEFAULTS_FILE" ]] || { echo 'Missing MySQL client options file' >&2; exit 1; }
[[ -f "$BACKUP_RECIPIENT_CERT" ]] || { echo 'Missing backup recipient certificate' >&2; exit 1; }
[[ -f "$BACKUP_SIGN_CERT" && -f "$BACKUP_SIGN_KEY" ]] || { echo 'Missing backup signing certificate or key' >&2; exit 1; }
cert_pub=$(openssl x509 -in "$BACKUP_SIGN_CERT" -pubkey -noout)
key_pub=$(openssl pkey -in "$BACKUP_SIGN_KEY" -passin pass: -pubout)
[[ "$cert_pub" == "$key_pub" ]] || { echo 'Signing certificate and key do not match' >&2; exit 1; }
recipient_pub=$(openssl x509 -in "$BACKUP_RECIPIENT_CERT" -pubkey -noout)
[[ "$cert_pub" != "$recipient_pub" ]] || { echo 'Signing and recovery keys must differ' >&2; exit 1; }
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
dump_database | gzip -c | openssl cms -encrypt -binary -aes-256-gcm -stream -outform DER "$BACKUP_RECIPIENT_CERT" | openssl cms -sign -binary -stream -nodetach -noattr -nocerts -signer "$BACKUP_SIGN_CERT" -inkey "$BACKUP_SIGN_KEY" -outform DER > "$tmp"
openssl cms -cmsout -inform DER -in "$tmp" -noout
mv "$tmp" "$destination"
find "$BACKUP_DIR" -type f -name "${DATABASE_NAME}-*.sql.gz.p7m" -mtime "+$BACKUP_RETENTION_DAYS" -delete
echo "$destination"
