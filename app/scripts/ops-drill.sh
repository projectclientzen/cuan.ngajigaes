#!/usr/bin/env bash
# Latihan backup -> restore LOKAL (npm run ops:drill). Hanya di cluster uji lokal; menolak DB di luar awalan ngajigaes_*.
#   DRILL_SOURCE_DB=ngajigaes_test (bawaan) atau ngajigaes_perf (100.000 order, untuk waktu pemulihan yang lebih realistis)
# Membuktikan: backup terenkripsi, restore ke DB baru, pembayaran/opt-out/pesan terkirim identik, pengiriman tetap tertutup,
# serta tiga kegagalan yang harus terdeteksi (kunci salah, berkas rusak, data berubah setelah backup).
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; cd "$here"
BASE_URL="${DATABASE_URL:-$(cat .pgdata/database-url)}"
SRC_DB="${DRILL_SOURCE_DB:-ngajigaes_test}"
case "$SRC_DB" in ngajigaes_*) ;; *) echo "menolak sumber $SRC_DB" >&2; exit 1;; esac
ROOT="${BASE_URL%/*}"
WORK="$here/.pgdata/ops-drill"; rm -rf "$WORK"; mkdir -p "$WORK"; chmod 700 "$WORK"
DRILL=ngajigaes_drill_src; R1=ngajigaes_restore_drill; R2=ngajigaes_restore_tamper
fail=0
step() { echo; echo "== $*"; }
expect() { local want="$1" got="$2" what="$3"; if [ "$want" = "$got" ]; then echo "  OK  $what"; else echo "  GAGAL  $what (harapan $want, hasil $got)"; fail=1; fi; }

step "1. Siapkan DB latihan dari $SRC_DB dan isi fixture opt-out/pesan"
psql "$ROOT/postgres" -qc "drop database if exists $DRILL with (force)" -c "drop database if exists $R1 with (force)" -c "drop database if exists $R2 with (force)"
psql "$ROOT/postgres" -qc "create database $DRILL template $SRC_DB" || { echo "gagal menyalin $SRC_DB (ada koneksi aktif?)"; exit 1; }
DATABASE_URL="$ROOT/$DRILL" npm run --silent ops:drill-fixture

step "2. Kunci age (pribadi hanya di folder latihan; kunci publik dipakai backup)"
age-keygen -o "$WORK/kunci-pribadi.txt" 2>"$WORK/pub.txt"; chmod 600 "$WORK/kunci-pribadi.txt"
PUB="$(grep -o 'age1[a-z0-9]*' "$WORK/pub.txt" | head -1)"; echo "  kunci publik $PUB"

step "3. Backup terenkripsi"
OUT="$(DATABASE_URL="$ROOT/$DRILL" AGE_RECIPIENT="$PUB" ./scripts/ops-backup.sh "$WORK/backup")"; echo "$OUT" | head -1
PREFIX="$(echo "$OUT" | tail -1)"
expect "0" "$(grep -c 'PGDMP' "$PREFIX.dump.age" || true)" "berkas backup tidak berisi teks dump mentah (terenkripsi)"
ls -la "$WORK/backup" | sed 's/^/  /'

step "4. Restore ke DB baru dan verifikasi (harus LULUS)"
TARGET_URL="$ROOT/$R1" AGE_IDENTITY_FILE="$WORK/kunci-pribadi.txt" ./scripts/ops-restore.sh "$PREFIX"; expect "0" "$?" "restore + verifikasi"
expect "ng_purge_owner" "$(psql "$ROOT/$R1" -Atc "select pg_get_userbyid(proowner) from pg_proc where proname = 'ng_purge_messages'")" "fungsi purge kembali milik ng_purge_owner"
expect "t" "$(psql "$ROOT/$R1" -Atc "select has_table_privilege('ngajigaes_app','orders','insert') and not has_table_privilege('ngajigaes_app','message_blocks','delete')")" "grant peran aplikasi terpasang lagi"
echo "  status pengiriman setelah restore:"; psql "$ROOT/$R1" -Atc "select halted, reason from woowa_sender" | sed 's/^/    /'

step "5. Kegagalan yang harus terdeteksi"
TARGET_URL="$ROOT/ngajigaes_restore_salah" AGE_IDENTITY_FILE="$WORK/kunci-pribadi.txt" ./scripts/ops-restore.sh "$PREFIX.korup" >/dev/null 2>&1; expect "1" "$?" "prefiks tidak ada ditolak"
cp "$PREFIX.dump.age" "$WORK/rusak.dump.age"; cp "$PREFIX.sha256" "$WORK/rusak.sha256"
printf 'X' | dd of="$WORK/rusak.dump.age" bs=1 seek=200 conv=notrunc 2>/dev/null
( cd "$WORK" && sed -i "s#  .*#  rusak.dump.age#" rusak.sha256 )
cp "$PREFIX.snapshot.json" "$WORK/rusak.snapshot.json"
TARGET_URL="$ROOT/ngajigaes_restore_rusak" AGE_IDENTITY_FILE="$WORK/kunci-pribadi.txt" ./scripts/ops-restore.sh "$WORK/rusak" >/dev/null 2>&1; expect "1" "$?" "berkas rusak ditolak oleh sha256 (restore tidak dimulai)"
psql "$ROOT/postgres" -Atc "select count(*) from pg_database where datname = 'ngajigaes_restore_rusak'" | xargs -I{} bash -c '[ {} = 0 ] && echo "  OK  DB target tidak dibuat" || { echo "  GAGAL  DB target dibuat"; exit 1; }'
age-keygen -o "$WORK/kunci-lain.txt" 2>/dev/null; chmod 600 "$WORK/kunci-lain.txt"
TARGET_URL="$ROOT/ngajigaes_restore_kunci" AGE_IDENTITY_FILE="$WORK/kunci-lain.txt" ./scripts/ops-restore.sh "$PREFIX" >/dev/null 2>&1; expect "1" "$?" "kunci pribadi salah tidak bisa mendekripsi"
psql "$ROOT/postgres" -qc "drop database if exists ngajigaes_restore_kunci with (force)" -c "drop database if exists ngajigaes_restore_rusak with (force)" 2>/dev/null

step "6. Data berubah setelah backup harus tertangkap verifikasi"
TARGET_URL="$ROOT/$R2" AGE_IDENTITY_FILE="$WORK/kunci-pribadi.txt" ./scripts/ops-restore.sh "$PREFIX" >/dev/null 2>&1
# Dua perubahan diam-diam: satu pembayaran lunas hilang dan satu blokir opt-out hilang (perubahan nominal order ditolak skema sendiri).
psql "$ROOT/$R2" -v ON_ERROR_STOP=1 -qc "delete from payments where id = (select id from payments where status = 'paid' limit 1)" \
  -c "delete from message_blocks where dest_key = 'drill-dest-2'"
DATABASE_URL="$ROOT/$R2" npm run --silent ops:verify -- "$PREFIX.snapshot.json" > "$WORK/tamper.log" 2>&1; rc=$?
sed 's/^/  /' "$WORK/tamper.log" | head -12
expect "3" "$rc" "verifikasi menolak data yang berubah (pembayaran, opt-out)"

step "7. Bersihkan DB latihan"
psql "$ROOT/postgres" -qc "drop database if exists $DRILL with (force)" -c "drop database if exists $R1 with (force)" -c "drop database if exists $R2 with (force)"
rm -rf "$WORK"
[ "$fail" = 0 ] && echo && echo "LATIHAN LULUS" || { echo; echo "LATIHAN GAGAL"; exit 1; }
