#!/usr/bin/env bash
# Pulihkan dari penyimpanan di luar VPS ke database BARU, lalu verifikasi (OPERASI.md bagian 6). Tidak pernah menimpa DB yang ada.
#   AGE_IDENTITY_FILE=/aman/kunci-pribadi.txt  OFFSITE_REMOTE=remote:bucket/folder  TARGET_URL=postgres://.../db_baru \
#     restore-offsite.sh [latest | <nama-backup tanpa ekstensi>]
# OFFSITE_REMOTE kosong = pulihkan dari salinan lokal di BACKUP_DIR (/backup).
# Kunci pribadi diberikan pemilik hanya selama latihan/pemulihan (mount sementara); jangan disimpan di VPS.
set -euo pipefail
: "${TARGET_URL:?TARGET_URL}" "${AGE_IDENTITY_FILE:?AGE_IDENTITY_FILE}"
APP_DIR="${APP_DIR:-/srv/app}"
WORK="${RESTORE_DIR:-/restore}"
want="${1:-latest}"
log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) restore-offsite: $*"; }
. "$(dirname "${BASH_SOURCE[0]}")/periksa-tujuan.sh"
if [ -n "${OFFSITE_REMOTE:-}" ]; then periksa_tujuan "$OFFSITE_REMOTE" || exit 1; else OFFSITE_REMOTE="${BACKUP_DIR:-/backup}"; fi
t0=$(date +%s)
if [ "$want" = "latest" ]; then
  want="$(rclone lsf "$OFFSITE_REMOTE" --files-only --include '*.dump.age' | sort | tail -n 1)"
  want="${want%.dump.age}"
fi
[ -n "$want" ] || { log "tidak ada backup di $OFFSITE_REMOTE"; exit 1; }
log "memulihkan $want"
mkdir -p "$WORK"; chmod 700 "$WORK"
for ext in dump.age sha256 snapshot.json; do rclone copyto "$OFFSITE_REMOTE/$want.$ext" "$WORK/$want.$ext"; done
t1=$(date +%s)
log "unduh dari luar VPS $(( t1 - t0 )) dtk ($(du -h "$WORK/$want.dump.age" | cut -f1))"
TARGET_URL="$TARGET_URL" AGE_IDENTITY_FILE="$AGE_IDENTITY_FILE" "$APP_DIR/scripts/ops-restore.sh" "$WORK/$want"
log "total pemulihan $(( $(date +%s) - t0 )) dtk (unduh $(( t1 - t0 )) dtk + restore/verifikasi $(( $(date +%s) - t1 )) dtk)"
for ext in dump.age sha256 snapshot.json; do rm -f "${WORK:?}/${want:?}.$ext"; done
