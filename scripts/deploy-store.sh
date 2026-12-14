#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
[[ $# == 1 && "$1" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]] || { echo 'Usage: deploy-store.sh store-id' >&2; exit 1; }
store="$1"
config="${M77_CONFIG_ROOT:-/etc/m77}/${store}.env"
backup_config="${M77_CONFIG_ROOT:-/etc/m77}/${store}-backup.env"
[[ -f "$config" && -f "$backup_config" ]] || { echo 'Missing store configuration' >&2; exit 1; }
# Configuration files are trusted administrator-maintained shell files, never in Git.
set -a
source "$config"
source "$backup_config"
set +a
: "${PORT:?Missing port}" "${DATABASE_URL:?Missing database URL}" "${BACKUP_DIR:?Missing backup directory}" "${BACKUP_RECIPIENT_CERT:?Missing backup certificate}" "${BACKUP_SIGN_CERT:?Missing signing certificate}" "${BACKUP_SIGN_KEY:?Missing signing key}"
[[ -f "$BACKUP_RECIPIENT_CERT" ]] || { echo 'Missing backup certificate file' >&2; exit 1; }
[[ -f "$BACKUP_SIGN_CERT" && -f "$BACKUP_SIGN_KEY" ]] || { echo 'Missing signing certificate or key file' >&2; exit 1; }
cert_pub=$(openssl x509 -in "$BACKUP_SIGN_CERT" -pubkey -noout)
key_pub=$(openssl pkey -in "$BACKUP_SIGN_KEY" -passin pass: -pubout)
[[ "$cert_pub" == "$key_pub" ]] || { echo 'Signing certificate and key do not match' >&2; exit 1; }
recipient_pub=$(openssl x509 -in "$BACKUP_RECIPIENT_CERT" -pubkey -noout)
[[ "$cert_pub" != "$recipient_pub" ]] || { echo 'Signing and recovery keys must differ' >&2; exit 1; }
[[ "$PORT" =~ ^[0-9]+$ ]] && (( PORT > 0 && PORT < 65536 )) || { echo 'Invalid port' >&2; exit 1; }
tmpdir=$(mktemp -d)
trap 'rm -rf "$tmpdir"' EXIT
node --input-type=module - "$tmpdir" <<'NODE'
import fs from 'node:fs';
const url = new URL(process.env.DATABASE_URL);
if (url.protocol !== 'mysql:') throw new Error('Expected mysql URL');
const db = decodeURIComponent(url.pathname.slice(1));
if (!/^[A-Za-z0-9_]+$/.test(db)) throw new Error('Invalid database name');
const quote = s => '"' + s.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
fs.writeFileSync(`${process.argv[2]}/client.cnf`, `[client]\nprotocol=tcp\nhost=${quote(url.hostname)}\nport=${url.port || '3306'}\nuser=${quote(decodeURIComponent(url.username))}\npassword=${quote(decodeURIComponent(url.password))}\n`, { mode: 0o600 });
fs.writeFileSync(`${process.argv[2]}/name`, db, { mode: 0o600 });
NODE
export MYSQL_DEFAULTS_FILE="$tmpdir/client.cnf"
export DATABASE_NAME="$(cat "$tmpdir/name")"
service="m77-backend@${store}.service"
app="${M77_STORES_ROOT:-/srv/m77/stores}/${store}/current/backend/app"
[[ -d "$app" ]] || { echo 'Missing application release' >&2; exit 1; }
echo 'Stopping writes for this store'
systemctl stop "$service"
echo 'Creating pre-migration snapshot'
bash "${M77_BACKUP_SCRIPT:-/opt/m77/bin/backup-database.sh}"
echo 'Applying migrations'
(cd "$app" && pnpm prisma migrate deploy)
systemctl start "$service"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null; then echo 'Store is healthy'; exit 0; fi
  sleep 1
done
systemctl stop "$service"
echo 'Health check failed; service stopped. Restore only after reviewing snapshot and any writes.' >&2
exit 1
