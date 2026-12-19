#!/usr/bin/env bash
# Penjadwal backup harian di dalam layanan `backup` (tanpa cron/Docker socket di host).
#   BACKUP_AT_UTC=19:00            jam harian UTC (19:00 UTC = 02:00 WIB)
#   BACKUP_INTERVAL_SECONDS=N      HANYA UNTUK LATIHAN: ulangi tiap N detik (menggantikan jam harian)
#   BACKUP_ON_START=true           jalankan sekali saat mulai
# Kegagalan satu putaran dicatat dan putaran berikutnya tetap jalan; alarm umur backup (ops:check) menangkap backup yang berhenti.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) jadwal-backup: $*"; }
run() { if "$HERE/backup-offsite.sh"; then log "putaran OK"; else log "putaran GAGAL (kode $?)"; fi; }
[ "${BACKUP_ON_START:-false}" = "true" ] && run
while true; do
  now=$(date -u +%s)
  if [ -n "${BACKUP_INTERVAL_SECONDS:-}" ]; then
    wait=$BACKUP_INTERVAL_SECONDS
  else
    at="${BACKUP_AT_UTC:-19:00}"
    next=$(date -u -d "today $at" +%s)
    [ "$next" -le "$now" ] && next=$(date -u -d "tomorrow $at" +%s)
    wait=$(( next - now ))
  fi
  log "putaran berikutnya dalam ${wait} dtk"
  sleep "$wait"
  run
done
