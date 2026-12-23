#!/usr/bin/env bash
# Satu putaran backup: pg_dump -> age (kunci publik) -> folder lokal -> salin ke penyimpanan DI LUAR VPS -> verifikasi -> retensi.
# Dijalankan di image `ops` (layanan `backup`) atau langsung di VPS tanpa Docker. Memakai app/scripts/ops-backup.sh.
#   env wajib : DATABASE_URL, AGE_RECIPIENT (atau AGE_RECIPIENT_FILE), OFFSITE_REMOTE ("remote:bucket/folder", rclone)
#   env opsi  : BACKUP_DIR (/backup), RETENTION_DAILY/WEEKLY/MONTHLY (14/8/12), LOCAL_KEEP_DAYS (3), APP_DIR (/srv/app)
# Keluar non-nol bila ada langkah gagal. Backup yang tidak terverifikasi di luar VPS dianggap GAGAL.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL}" "${OFFSITE_REMOTE:?OFFSITE_REMOTE}"
APP_DIR="${APP_DIR:-/srv/app}"
DIR="${BACKUP_DIR:-/backup}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) backup-offsite: $*"; }

# Berkas baru ditulis ke $DIR/pending. Hanya backup yang TERVERIFIKASI di luar VPS dipindah ke $DIR; alarm umur backup
# (ops:check, OPS_BACKUP_DIR=$DIR) hanya melihat $DIR, jadi unggahan yang gagal membuat alarm berbunyi, bukan diam-diam hijau.
# Backup yang tertinggal di pending (jaringan putus kemarin) ikut diunggah pada putaran berikutnya.
PENDING="$DIR/pending"
mkdir -p "$PENDING"; chmod 700 "$PENDING"
t0=$(date +%s)
out="$("$APP_DIR/scripts/ops-backup.sh" "$PENDING")"
echo "$out" | head -n -1
NAME="$(basename "$(echo "$out" | tail -n 1)")"
log "backup lokal $NAME selesai $(( $(date +%s) - t0 )) dtk"

case "$OFFSITE_REMOTE" in /*) log "PERINGATAN: tujuan $OFFSITE_REMOTE ada di VPS ini, bukan backup luar VPS" ;; esac
t1=$(date +%s)
rclone copy "$PENDING" "$OFFSITE_REMOTE" --include '*.dump.age' --include '*.sha256' --include '*.snapshot.json' --s3-no-check-bucket --checksum
log "unggah ke luar VPS $(( $(date +%s) - t1 )) dtk"

# Verifikasi dari tujuan: unduh ulang (stream) lalu cocokkan sha256 dengan berkas .sha256 yang dibuat saat backup.
fail=0
for f in "$PENDING"/*.dump.age; do
  [ -e "$f" ] || continue
  n="$(basename "$f" .dump.age)"
  want="$(cut -d' ' -f1 "$PENDING/$n.sha256")"
  got="$(rclone cat "$OFFSITE_REMOTE/$n.dump.age" | sha256sum | cut -d' ' -f1)"
  if [ "$want" = "$got" ]; then
    log "verifikasi tujuan OK $n (sha256 ${want:0:16}...)"
    mv "$PENDING/$n.dump.age" "$PENDING/$n.sha256" "$PENDING/$n.snapshot.json" "$DIR/"
  else
    log "GAGAL verifikasi tujuan $n: sha256 tidak cocok; tetap di pending"; fail=1
  fi
done
[ "$fail" = 0 ] || exit 1

# Retensi di tujuan, lalu lokal. Skrip menolak menghapus lebih dari 50 backup sekaligus (pelindung terhadap salah ambil daftar).
rclone lsf "$OFFSITE_REMOTE" --include '*.dump.age' \
  | node "$HERE/retensi-backup.mjs" --daily "${RETENTION_DAILY:-14}" --weekly "${RETENTION_WEEKLY:-8}" --monthly "${RETENTION_MONTHLY:-12}" \
  | while read -r old; do
      for ext in dump.age sha256 snapshot.json; do rclone deletefile "$OFFSITE_REMOTE/$old.$ext" || true; done
      log "retensi: hapus $old dari luar VPS"
    done
find "$DIR" -maxdepth 1 -type f \( -name '*.dump.age' -o -name '*.sha256' -o -name '*.snapshot.json' \) -mtime +"${LOCAL_KEEP_DAYS:-3}" -delete
log "selesai $(( $(date +%s) - t0 )) dtk"
