#!/usr/bin/env bash
# Crypto regression; fake mysql commands guarantee this test cannot connect to a database.
set -Eeuo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/bin" "$scratch/backups"
cat > "$scratch/bin/mysqldump" <<'MOCK'
#!/bin/sh
if [ "$1" = --help ]; then echo --column-statistics; else echo 'fictional test data'; fi
MOCK
cat > "$scratch/bin/mysql" <<'MOCK'
#!/bin/sh
case " $* " in *' -e '*) touch "$MARKER" ;; *) cat > "$RESTORED" ;; esac
MOCK
chmod +x "$scratch/bin/mysqldump" "$scratch/bin/mysql"
export PATH="$scratch/bin:$PATH" MARKER="$scratch/created" RESTORED="$scratch/restored"
openssl req -x509 -newkey rsa:2048 -nodes -subj '/CN=recovery-test' -keyout "$scratch/recovery.key" -out "$scratch/recovery.crt" -days 1 >/dev/null 2>&1
openssl req -x509 -newkey rsa:2048 -nodes -subj '/CN=signer-test' -keyout "$scratch/sign.key" -out "$scratch/sign.crt" -days 1 >/dev/null 2>&1
openssl req -x509 -newkey rsa:2048 -nodes -subj '/CN=untrusted-test' -keyout "$scratch/untrusted.key" -out "$scratch/untrusted.crt" -days 1 >/dev/null 2>&1
touch "$scratch/client.cnf"
export MYSQL_DEFAULTS_FILE="$scratch/client.cnf" DATABASE_NAME=isolated_test BACKUP_DIR="$scratch/backups" BACKUP_RECIPIENT_CERT="$scratch/recovery.crt" BACKUP_SIGN_CERT="$scratch/sign.crt" BACKUP_SIGN_KEY="$scratch/sign.key" BACKUP_PRIVATE_KEY="$scratch/recovery.key" BACKUP_VERIFY_CERT="$scratch/sign.crt" TEST_DATABASE_NAME=isolated_restore_test
scripts=$(cd "$(dirname "$0")/.." && pwd)
archive=$(bash "$scripts/backup-database.sh")
bash "$scripts/restore-test-database.sh" "$archive"
[[ -e "$MARKER" ]] && grep -qx 'fictional test data' "$RESTORED"
python3 - "$archive" "$scratch/tampered.p7m" <<'PY'
import pathlib, sys
data = bytearray(pathlib.Path(sys.argv[1]).read_bytes())
data[len(data) // 2] ^= 1
pathlib.Path(sys.argv[2]).write_bytes(data)
PY
rm "$MARKER"
if bash "$scripts/restore-test-database.sh" "$scratch/tampered.p7m" >/dev/null 2>&1; then echo 'Tampered backup accepted' >&2; exit 1; fi
[[ ! -e "$MARKER" ]]
if BACKUP_VERIFY_CERT="$scratch/untrusted.crt" bash "$scripts/restore-test-database.sh" "$archive" >/dev/null 2>&1; then echo 'Untrusted signer accepted' >&2; exit 1; fi
[[ ! -e "$MARKER" ]]
if BACKUP_SIGN_KEY="$scratch/untrusted.key" bash "$scripts/backup-database.sh" >/dev/null 2>&1; then echo 'Mismatched signing key accepted' >&2; exit 1; fi
if BACKUP_SIGN_CERT="$scratch/recovery.crt" BACKUP_SIGN_KEY="$scratch/recovery.key" bash "$scripts/backup-database.sh" >/dev/null 2>&1; then echo 'Shared recovery/signing key accepted' >&2; exit 1; fi
echo 'Signed encrypted backup: restore OK; tamper, untrusted signer, mismatched and shared key rejected'
