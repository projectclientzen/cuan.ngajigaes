#!/usr/bin/env bash
# Restore ke database BARU (tidak pernah menimpa DB yang ada) dari backup terenkripsi, lalu verifikasi sebelum pengiriman dibuka.
#   AGE_IDENTITY_FILE=kunci-pribadi.txt  TARGET_URL=postgres://.../db_baru  ./scripts/ops-restore.sh <prefiks-backup> [--drop-target]
# Langkah: cek sha256 -> dekripsi -> buat DB -> pg_restore -> migrasi (bila skema backup lebih lama) -> peran/grant -> TUTUP pengiriman -> ops:verify.
# Pengiriman WooWa dibiarkan TERTUTUP. Membukanya (halted=false) adalah langkah manual setelah verifikasi lulus dan pemilik setuju.
set -euo pipefail
BASE="${1:?prefiks backup (tanpa .dump.age)}"
TARGET="${TARGET_URL:?TARGET_URL}"
ID="${AGE_IDENTITY_FILE:?AGE_IDENTITY_FILE}"
DB="${TARGET##*/}"; DB="${DB%%\?*}"
ADMIN="${TARGET%/*}/postgres"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "$DB" in ngajigaes_prod*|ngajigaes_live*) echo "ops-restore: menolak target bernama produksi tanpa DB baru" >&2; exit 1;; esac
t0=$(date +%s)
( cd "$(dirname "$BASE")" && sha256sum -c "$(basename "$BASE").sha256" )
[ "${2:-}" = "--drop-target" ] && psql "$ADMIN" -v ON_ERROR_STOP=1 -qc "drop database if exists $DB with (force)"
psql "$ADMIN" -v ON_ERROR_STOP=1 -qc "create database $DB"
age -d -i "$ID" "$BASE.dump.age" | pg_restore --no-owner --no-privileges --exit-on-error --dbname="$TARGET"
echo "ops-restore: dump dipulihkan ke $DB dalam $(( $(date +%s) - t0 )) dtk"
cd "$here"
# TARGET harus superuser. MIGRATE_DATABASE_URL dikosongkan agar migrasi tidak pernah lari ke database lain.
MIGRATE_DATABASE_URL= DATABASE_URL="$TARGET" npm run --silent db:migrate | tail -1
# pg_restore --no-owner --no-privileges membuang pemilik dan grant: pasang lagi. Sandi peran tidak diubah oleh pemulihan.
NG_MIGRATE_DB_PASSWORD= NG_APP_DB_PASSWORD= NG_WORKER_DB_PASSWORD= ADMIN_DATABASE_URL="$TARGET" npm run --silent db:roles | tail -1
DATABASE_URL="$TARGET" npm run --silent ops:verify -- "$BASE.snapshot.json" --halt
echo "ops-restore: selesai dalam $(( $(date +%s) - t0 )) dtk (termasuk verifikasi)"
