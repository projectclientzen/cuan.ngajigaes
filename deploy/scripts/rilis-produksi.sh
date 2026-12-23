#!/usr/bin/env bash
# Rilis produksi satu perintah (README-produksi.md "Rilis dan mundur versi aplikasi"). Dijalankan di VPS.
# shellcheck disable=SC2317,SC2015  # fungsi dipanggil lewat trap; `A && B || tolak` disengaja
#   deploy/scripts/rilis-produksi.sh <hash commit>
# Keluaran akhir: blok RINGKASAN (tanpa nama host atau rahasia), boleh disalin sebagai bukti. Keluar 0 hanya bila semua lulus.
#   env opsi: CEK5_LIST (/etc/ngajigaes/cek5.list), NG_REPO, HEALTH_TRIES (36), HEALTH_SLEEP (5)
# Seluruh isi ada di dalam fungsi: `git checkout` boleh mengganti berkas ini saat sedang berjalan.
set -uo pipefail

ringkas() { echo "$*" >&2; }
tolak() { ringkas "DITOLAK: $*"; exit 1; }

cek5() {
  local h
  while read -r h _ || [ -n "$h" ]; do
    case "$h" in '' | \#*) continue ;; esac
    printf '%s ' "$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$h" </dev/null)"
  done <"$LIST"
}

sehat() {
  local i
  for ((i = 0; i < ${HEALTH_TRIES:-36}; i++)); do
    curl -s --max-time 5 http://127.0.0.1:3130/api/v1/health 2>/dev/null | grep -qE '"status" *: *"ok"' && return 0
    sleep "${HEALTH_SLEEP:-5}"
  done
  return 1
}

migrasi() { "${DC[@]}" run --rm --no-deps -T migrate npm run db:migrate -- --status </dev/null 2>>"$LOG" | grep -E '^\[[x ]\] '; }

mundur() {
  local ok=1 i
  ringkas "Mundur ke ${LAMA:0:7} ..."
  git checkout -q "$LAMA" >>"$LOG" 2>&1 || ok=0
  # Tag :produksi dikembalikan agar `up` berikutnya tidak menaikkan image rilis yang gagal.
  for i in web worker ops; do docker tag "ngajigaes-$i:sebelum" "ngajigaes-$i:produksi" >>"$LOG" 2>&1 || ok=0; done
  # --no-deps: `migrate` versi lama menolak database yang sudah memuat migrasi baru.
  "${DC[@]}" up -d --no-deps "${PROKSI[@]}" app worker worker-crm worker-woowa </dev/null >>"$LOG" 2>&1 || ok=0
  "${DC[@]}" up -d --no-deps backup </dev/null >>"$LOG" 2>&1 || ok=0
  if [ "$ok" = 1 ] && sehat; then echo "MUNDUR: kembali ke ${LAMA:0:7}, health ok"; else echo "MUNDUR GAGAL: periksa tangan (README bagian rilis), log $LOG"; fi
}

akhir() {
  local kode=$? hasil="BERHASIL" baris_mundur=""
  trap - EXIT INT TERM HUP
  if [ "$PERLU_MUNDUR" = 1 ]; then
    hasil="GAGAL"; kode=1
    baris_mundur="$(mundur)"
  fi
  local sesudah; sesudah="$(cek5)"
  local situs="sama"
  [ "$sesudah" = "$SEBELUM" ] || { situs="BERUBAH: BERHENTI, lapor"; kode=1; [ "$hasil" = BERHASIL ] && hasil="PERIKSA"; }
  local layanan
  layanan="$("${DC[@]}" ps -a --format '{{.Service}}={{.State}}({{.ExitCode}})' </dev/null 2>>"$LOG" | tr '\n' ' ')"
  echo "RINGKASAN rilis $(date -u +%Y-%m-%dT%H:%MZ): $hasil"
  echo "hash: ${LAMA:0:7} -> ${BARU:0:7}"
  echo "backup: selesai"
  [ -n "$baris_mundur" ] && echo "$baris_mundur"
  [ -n "$SEBAB" ] && echo "sebab: $SEBAB"
  echo "health: $HEALTH"
  echo "migrasi: $MIGRASI"
  echo "cek5 sebelum: $SEBELUM"
  echo "cek5 sesudah: $sesudah($situs)"
  echo "kontainer: $layanan"
  echo "log: $LOG"
  exit "$kode"
}

main() {
  local repo="${NG_REPO:-$(dirname "${BASH_SOURCE[0]:-$0}")/../..}"
  LIST="${CEK5_LIST:-/etc/ngajigaes/cek5.list}"
  [ $# -eq 1 ] || tolak "pakai: rilis-produksi.sh <hash commit>"
  [[ "$1" =~ ^[0-9a-f]{7,40}$ ]] || tolak "'$1' bukan hash commit"
  [ -r "$LIST" ] || tolak "berkas daftar 5 situs tidak ada: $LIST (satu host per baris)"
  grep -qvE '^[[:space:]]*(#|$)' "$LIST" || tolak "berkas daftar 5 situs kosong: $LIST"
  cd "$repo/deploy" || tolak "folder deploy tidak ada"
  [ -f env.production ] && [ -f env.ops.production ] || tolak "env.production atau env.ops.production tidak ada"
  [ -z "$(git status --porcelain)" ] || tolak "pohon git kotor (git status)"
  git fetch -q || tolak "git fetch gagal"
  BARU="$(git rev-parse --verify -q "$1^{commit}")" || tolak "hash $1 tidak ada di repo"
  LAMA="$(git rev-parse HEAD)" || tolak "HEAD tidak terbaca"

  unset NG_TAG
  DC=(docker compose --env-file env.production --env-file env.ops.production -f docker-compose.production.yml)
  # Batas-egress (README 8c) terpasang = kontainer proksi-keluar ada. `up` tanpa berkasnya membuka lagi jalan keluar.
  local proksi h
  proksi="$(docker ps -aq --filter label=com.docker.compose.project=ngajigaes-produksi --filter label=com.docker.compose.service=proksi-keluar)" \
    || tolak "docker ps gagal; status batas-egress tidak diketahui"
  PROKSI=()
  if [ -n "$proksi" ]; then
    for h in "$BARU" "$LAMA"; do
      git cat-file -e "$h:deploy/docker-compose.batas-egress.yml" 2>/dev/null \
        || tolak "batas-egress terpasang tetapi hash ${h:0:7} tidak memuat berkasnya (cabut dulu: README 8c)"
    done
    DC+=(-f docker-compose.batas-egress.yml); PROKSI=(proksi-keluar)
  # Konektor menyala = setiap `up` wajib memakai berkas egress (README bagian 8), kalau tidak worker terputus.
  elif grep -qE '^(CONNECTORS_ENABLED|META_SYNC_ENABLED|WOOWA_SEND_ENABLED)=true' env.production; then
    DC+=(-f docker-compose.egress.yml)
  fi
  DC+=(--profile ops)

  LOG="$(mktemp "${TMPDIR:-/tmp}/rilis-produksi.XXXXXX")" || tolak "tidak bisa membuat log"

  ringkas "Backup manual ..."
  local keluar
  keluar="$("${DC[@]}" run --rm --no-deps -T --entrypoint /srv/deploy-scripts/backup-offsite.sh backup </dev/null 2>&1)" \
    && grep -qE 'backup-offsite: selesai' <<<"$keluar" || { echo "$keluar" | tee -a "$LOG" | tail -5 >&2; tolak "backup gagal; tidak ada yang diubah"; }
  echo "$keluar" >>"$LOG"

  local i
  for i in web worker ops; do docker tag "ngajigaes-$i:produksi" "ngajigaes-$i:sebelum" >>"$LOG" 2>&1 || tolak "gagal menandai image ngajigaes-$i:sebelum"; done

  SEBELUM="$(cek5)"
  local mig_lama; mig_lama="$(migrasi)"

  PERLU_MUNDUR=1; SEBAB=""; HEALTH="tidak diperiksa"; MIGRASI="tidak diperiksa"
  trap akhir EXIT
  trap 'exit 130' INT TERM HUP
  git checkout -q "$BARU" >>"$LOG" 2>&1 || { SEBAB="git checkout gagal"; exit 1; }
  for i in web worker ops; do
    ringkas "Bangun image $i ..."
    nice -n 10 docker build -f Dockerfile --target "$i" -t "ngajigaes-$i:produksi" .. </dev/null >>"$LOG" 2>&1 || { SEBAB="build $i gagal"; exit 1; }
  done
  ringkas "up -d ..."
  "${DC[@]}" up -d </dev/null >>"$LOG" 2>&1 || { SEBAB="up -d gagal (cek migrasi di log)"; "${DC[@]}" logs --tail 20 roles migrate </dev/null >>"$LOG" 2>&1; exit 1; }
  if ! sehat; then
    HEALTH="GAGAL"; SEBAB="health tidak ok"
    "${DC[@]}" logs --tail 40 app </dev/null >>"$LOG" 2>&1
    exit 1
  fi
  HEALTH="ok"
  PERLU_MUNDUR=0
  local mig_baru baru tunda
  mig_baru="$(migrasi)"
  if [ -z "$mig_baru" ]; then
    MIGRASI="status tidak terbaca (lihat log)"; exit 1
  fi
  baru="$(grep '^\[x\]' <<<"$mig_baru" | grep -vxF -f <(echo "$mig_lama") | cut -c5- | tr '\n' ' ')"
  tunda="$(grep -c '^\[ \]' <<<"$mig_baru")"
  MIGRASI="applied $(grep -c '^\[x\]' <<<"$mig_baru"), pending $tunda, baru: ${baru:-tidak ada}"
  [ "$tunda" = 0 ] || exit 1
  exit 0
}

PERLU_MUNDUR=0
main "$@"; exit
