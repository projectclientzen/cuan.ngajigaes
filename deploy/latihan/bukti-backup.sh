#!/usr/bin/env bash
# Latihan L3: backup terenkripsi age terjadwal ke penyimpanan "luar VPS" tiruan, lalu restore dari sana ke database kosong dan verifikasi
# (OPERASI.md bagian 4 dan 6). Memakai stack staging lokal (siapkan.sh + `$LATIHAN_DIR/dc --profile nginx up -d`).
#   LATIHAN_DIR=... ./bukti-backup.sh
# Kunci pribadi hanya dipasang sementara ke kontainer restore (read-only) dan TIDAK ada di stack/volume lain.
set -uo pipefail
W="${LATIHAN_DIR:?LATIHAN_DIR}"
FASE="${1:-semua}"   # jadwal (langkah 0-5) | restore (langkah 6-10) | semua
DC="$W/dc --profile nginx --profile ops"
OFF=offsite:ngajigaes-backup/cuan-dashboard
PGU="postgres://ngajigaes:$(grep '^POSTGRES_PASSWORD=' "$W/env.staging" | cut -d= -f2)@db:5432"
hr() { echo; echo "=== $*"; }
sql() { $DC exec -T db psql -U ngajigaes -d "${2:-postgres}" -qAtc "$1"; }
rc() { $DC run --rm --no-deps -T --entrypoint rclone backup "$@"; }
now() { date +%s; }

fase_jadwal() {
hr "0. Siapkan tujuan 'luar VPS' (bucket dibuat oleh pemilik di penyedia nyata) dan mulai penjadwal"
docker exec ngajigaes-staging-offsite-1 mkdir -p /data/ngajigaes-backup
$DC run --rm --no-deps -T --entrypoint bash backup -c 'find /backup -type f -delete'   # bersihkan sisa percobaan sebelumnya
$DC up -d --force-recreate backup 2>&1 | tail -2
echo "jadwal latihan: tiap ${BACKUP_INTERVAL_SECONDS:-90} dtk (produksi: BACKUP_AT_UTC=19:00 harian). Menunggu 3 putaran terjadwal..."
sleep "${TUNGGU_JADWAL:-210}"

hr "1. Log penjadwal: putaran terjadwal, unggah, verifikasi tujuan, retensi"
$DC logs --no-log-prefix backup 2>&1 | grep -E "jadwal-backup|backup-offsite|ops-backup" | sed 's/^/  /'

hr "2. Isi penyimpanan luar VPS (rclone ls) dan folder lokal (hanya yang sudah TERVERIFIKASI di luar VPS ada di /backup)"
echo "-- luar VPS:"; rc ls "$OFF/staging" | sed 's/^/  /'
echo "-- lokal /backup (dipantau alarm umur backup):"; $DC run --rm --no-deps -T --entrypoint bash backup -c 'ls -la /backup /backup/pending' | sed 's/^/  /'

hr "3. Enkripsi: berkas terenkripsi age, tanpa teks dump mentah; kunci pribadi tidak ada di stack"
f="$($DC run --rm --no-deps -T --entrypoint bash backup -c 'ls /backup/*.dump.age | head -1')"
$DC run --rm --no-deps -T --entrypoint bash backup -c "echo -n '  header: '; head -c 22 $f; echo; echo -n '  PGDMP muncul di berkas: '; grep -c PGDMP $f || true" 2>&1
echo "  mencari 'AGE-SECRET-KEY' di env, volume backup dan kontainer backup/app/worker/db:"
n=0
for c in backup app worker db; do
  hit="$($DC run --rm --no-deps -T --entrypoint sh $c -c 'env; (grep -rl "AGE-SECRET-KEY" /backup /srv /home /tmp 2>/dev/null || true)' 2>/dev/null | grep -c "AGE-SECRET-KEY")"
  echo "    $c: $hit kecocokan"; n=$((n+hit))
done
echo "  total kecocokan kunci pribadi di stack: $n (harapan 0)"

hr "4. Alarm umur backup: worker membaca OPS_BACKUP_DIR (volume backup, read-only)"
echo "-- ops:check dengan ambang bawaan 26 jam:"
$DC exec -T worker npm run --silent ops:check 2>&1 | grep -iE "backup|exit" | sed 's/^/  /'
echo "-- ambang diperkecil (OPS_BACKUP_MAX_AGE_HOURS=0.005 = 18 dtk) agar terlihat alarm bunyi bila backup berhenti:"
$DC exec -T -e OPS_BACKUP_MAX_AGE_HOURS=0.005 worker npm run --silent ops:check 2>&1 | grep -iE "backup" | sed 's/^/  /'

hr "5. Kegagalan tujuan: penyimpanan luar VPS mati -> putaran GAGAL, tidak ada file baru 'terverifikasi' di /backup"
docker stop ngajigaes-staging-offsite-1 >/dev/null
before="$($DC run --rm --no-deps -T --entrypoint bash backup -c 'ls /backup/*.dump.age | wc -l')"
sleep "${TUNGGU_GAGAL:-100}"
$DC logs --no-log-prefix --since 2m backup 2>&1 | grep -E "jadwal-backup|backup-offsite|ERROR" | tail -6 | cut -c1-200 | sed 's/^/  /'
after="$($DC run --rm --no-deps -T --entrypoint bash backup -c 'ls /backup/*.dump.age | wc -l')"
echo "  jumlah *.dump.age terverifikasi di /backup: sebelum=$before sesudah=$after (tidak bertambah); menunggu di /backup/pending:"
$DC run --rm --no-deps -T --entrypoint bash backup -c 'ls /backup/pending | sed "s/^/    /"'
docker start ngajigaes-staging-offsite-1 >/dev/null; sleep 3
echo "-- penyimpanan hidup lagi; putaran berikutnya mengunggah semua yang menunggu di pending:"
sleep "${TUNGGU_PULIH:-100}"
$DC logs --no-log-prefix --since 2m backup 2>&1 | grep -E "jadwal-backup|backup-offsite|retensi" | tail -8 | cut -c1-200 | sed 's/^/  /'
$DC run --rm --no-deps -T --entrypoint bash backup -c 'echo -n "  isi pending sekarang: "; ls /backup/pending | wc -l'

$DC stop backup >/dev/null
}

fase_restore() {
hr "6. Data latihan: database sumber dengan fixture opt-out dan pesan (pembayaran dari seed), dicadangkan lewat jalur yang sama"
sql "drop database if exists ngajigaes_drill_src with (force)"; sql "create database ngajigaes_drill_src"
$DC run --rm --no-deps -T -e DATABASE_URL="$PGU/ngajigaes_drill_src" -e NG_SEED_PASSWORD=sekali-pakai-latihan --entrypoint bash backup -c \
  'cd /srv/app && npm run --silent db:migrate | tail -1 && npm run --silent db:seed:test | tail -1 && npm run --silent ops:drill-fixture'
$DC run --rm --no-deps -T -e DATABASE_URL="$PGU/ngajigaes_drill_src" -e OFFSITE_REMOTE="$OFF/latihan" --entrypoint /srv/deploy-scripts/backup-offsite.sh backup 2>&1 | grep -E "backup-offsite|ops-backup" | cut -c1-200 | sed 's/^/  /'

# Kunci pribadi dipasang read-only. Kontainer berjalan sebagai uid 1000, jadi salinan sementara dibuat milik uid 1000 mode 0400
# (sama seperti yang dilakukan pemilik di VPS) dan dihapus segera setelah restore.
restore() { # $1 = jalur di luar VPS, $2 = nama DB target, $3 = berkas kunci
  local tmp="$W/kunci/sementara-$$.txt" r
  install -m 0400 -o 1000 -g 1000 "$3" "$tmp"
  $DC run --rm --no-deps -T -v "$tmp:/kunci/pribadi.txt:ro" -e AGE_IDENTITY_FILE=/kunci/pribadi.txt -e OFFSITE_REMOTE="$OFF/$1" -e TARGET_URL="$PGU/$2" --entrypoint /srv/deploy-scripts/restore-offsite.sh backup latest
  r=$?
  rm -f "${tmp:?}"
  return $r
}

hr "7. RESTORE dari penyimpanan luar VPS ke database KOSONG (latest) + verifikasi OPERASI bagian 6: pembayaran, opt-out, pesan terkirim"
sql "drop database if exists ngajigaes_restore_latihan with (force)"
t0=$(now); restore latihan ngajigaes_restore_latihan "$W/kunci/pribadi.txt" 2>&1 | grep -v "Config file" | sed 's/^/  /'; r=${PIPESTATUS[0]}; echo "  WAKTU PULIH (unduh + dekripsi + restore + migrasi + verifikasi): $(( $(now) - t0 )) dtk; KODE KELUAR restore = $r (harapan 0)"
echo "-- status pengiriman setelah restore (harus halted=true):"; sql "select halted, reason from woowa_sender" ngajigaes_restore_latihan | sed 's/^/  /'
echo "-- hitungan kontrol dibanding sumber:"
for t in orders payments message_blocks messages; do echo "  $t sumber=$(sql "select count(*) from $t" ngajigaes_drill_src) pulih=$(sql "select count(*) from $t" ngajigaes_restore_latihan)"; done

hr "8. RESTORE backup TERJADWAL database staging (latest di folder staging) ke database kosong lain"
sql "drop database if exists ngajigaes_restore_staging with (force)"
t0=$(now); restore staging ngajigaes_restore_staging "$W/kunci/pribadi.txt" 2>&1 | grep -v "Config file" | sed 's/^/  /'; r=${PIPESTATUS[0]}; echo "  WAKTU PULIH: $(( $(now) - t0 )) dtk; KODE KELUAR restore = $r (harapan 0)"

hr "9. Kegagalan yang harus terdeteksi saat restore dari luar VPS"
age-keygen -o "$W/kunci/kunci-lain.txt" 2>/dev/null
sql "drop database if exists ngajigaes_restore_salah with (force)"
restore latihan ngajigaes_restore_salah "$W/kunci/kunci-lain.txt" 2>&1 | grep -iE "no identity matched|error" | head -2 | sed 's/^/    /'; echo "  kunci pribadi salah -> kode keluar ${PIPESTATUS[0]} (harapan non-nol)"
echo "  berkas di tujuan dirusak 1 byte (simulasi korupsi di penyimpanan) -> sha256 harus menolak:"
victim="$(rc lsf "$OFF/latihan" --include '*.dump.age' | sort | tail -1)"
docker exec ngajigaes-staging-offsite-1 sh -c "printf X | dd of=/data/ngajigaes-backup/latihan/$victim bs=1 seek=300 conv=notrunc 2>/dev/null"
sql "drop database if exists ngajigaes_restore_rusak with (force)"
restore latihan ngajigaes_restore_rusak "$W/kunci/pribadi.txt" 2>&1 | grep -iE "sha256|FAILED|gagal|tidak cocok" | head -3 | sed 's/^/    /'
echo "  DB target tidak dibuat bila checksum gagal: $(sql "select count(*) from pg_database where datname='ngajigaes_restore_rusak'") (harapan 0)"

hr "10. Bersihkan DB latihan"
for d in ngajigaes_drill_src ngajigaes_restore_latihan ngajigaes_restore_staging ngajigaes_restore_salah ngajigaes_restore_rusak; do sql "drop database if exists $d with (force)"; done
rm -f "$W/kunci/kunci-lain.txt"
echo "selesai"
}

case "$FASE" in jadwal) fase_jadwal;; restore) fase_restore;; semua) fase_jadwal; fase_restore;; esac
