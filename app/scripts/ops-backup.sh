#!/usr/bin/env bash
# Backup terenkripsi satu database: pg_dump (format custom) -> age (kunci publik penerima) -> berkas .dump.age + .sha256 + snapshot data.
# Kunci pribadi TIDAK ada di server aplikasi; hanya kunci publik (AGE_RECIPIENT atau AGE_RECIPIENT_FILE) yang dipakai di sini.
#   DATABASE_URL=...  AGE_RECIPIENT=age1... | AGE_RECIPIENT_FILE=kunci-publik.txt  ./scripts/ops-backup.sh <folder-tujuan>
# Hasil: <folder>/<db>-<stempel>.dump.age, .sha256, .snapshot.json. Salin ke penyimpanan DI LUAR VPS (rclone/rsync), lalu uji restore bulanan.
set -euo pipefail
OUT="${1:?folder tujuan}"
URL="${DATABASE_URL:?DATABASE_URL}"
RECIP=()
[ -n "${AGE_RECIPIENT:-}" ] && RECIP+=(-r "$AGE_RECIPIENT")
[ -n "${AGE_RECIPIENT_FILE:-}" ] && RECIP+=(-R "$AGE_RECIPIENT_FILE")
[ ${#RECIP[@]} -gt 0 ] || { echo "ops-backup: set AGE_RECIPIENT atau AGE_RECIPIENT_FILE (kunci publik)" >&2; exit 1; }
DB="${URL##*/}"; DB="${DB%%\?*}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT"; chmod 700 "$OUT"
BASE="$OUT/$DB-$STAMP"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Snapshot data dulu (bukti pembanding restore): urutan sama dengan dump, dari DB yang sama.
(cd "$here" && npm run --silent ops:snapshot -- "$BASE.snapshot.json" >/dev/null)
t0=$(date +%s)
pg_dump --format=custom --no-owner --no-privileges --dbname="$URL" | age "${RECIP[@]}" -o "$BASE.dump.age"
chmod 600 "$BASE.dump.age"
( cd "$OUT" && sha256sum "$(basename "$BASE").dump.age" > "$(basename "$BASE").sha256" )
echo "ops-backup: $BASE.dump.age ($(du -h "$BASE.dump.age" | cut -f1), $(( $(date +%s) - t0 )) dtk)"
echo "$BASE"
