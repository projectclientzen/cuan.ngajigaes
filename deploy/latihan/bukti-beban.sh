#!/usr/bin/env bash
# Latihan L4: uji beban ulang di stack terkontainer (proksi nginx TLS -> web -> PostgreSQL 16 di kontainer).
# 100.000 order, 10 pengguna, p95 API (scripts/perf-seed.ts dan perf-run.ts). Mencatat CPU/RAM tiap kontainer saat uji.
# BUKAN janji kapasitas VPS: mesin latihan berbagi CPU dengan seluruh stack, Docker, dan pengukur itu sendiri.
#   LATIHAN_DIR=... ./bukti-beban.sh
set -uo pipefail
W="${LATIHAN_DIR:?LATIHAN_DIR}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PGPW="$(grep '^POSTGRES_PASSWORD=' "$W/env.staging" | cut -d= -f2)"
export PERF_DATABASE_URL="postgres://ngajigaes:$PGPW@db:5432/ngajigaes_perf"
export PERF_OUT="$W/hasil/perf"; mkdir -p "$PERF_OUT"; chmod 777 "$PERF_OUT"
export EXTRA_COMPOSE="$HERE/docker-compose.beban.yml"
DC="$W/dc --profile nginx"
STAGING_DC="env -u EXTRA_COMPOSE $W/dc --profile nginx"
hr() { echo; echo "=== $*"; }

hr "0. Mesin dan stack"
echo "  CPU: $(nproc) vCPU, RAM: $(free -m | awk '/Mem:/{print $2}') MB, disk bebas: $(df -h / | awk 'NR==2{print $4}')"
docker version --format '  Docker {{.Server.Version}}'; $DC images --format '  {{.Service}} {{.Repository}}:{{.Tag}} {{.Size}}' 2>/dev/null | sort -u
docker exec ngajigaes-staging-db-1 psql -U ngajigaes -d postgres -Atc "select '  '||version()" | cut -c1-80
echo "  parameter PostgreSQL: $(docker exec ngajigaes-staging-db-1 psql -U ngajigaes -d postgres -Atc "show shared_buffers" ) shared_buffers, fsync=$(docker exec ngajigaes-staging-db-1 psql -U ngajigaes -d postgres -Atc "show fsync"), tanpa batas CPU/RAM kontainer"

hr "1. Seed 100.000 order di database ngajigaes_perf (PostgreSQL kontainer; fsync menyala)"
t0=$(date +%s)
$DC --profile perf run --rm --no-deps -T perf bash -c 'cd /srv/app && PERF_ORDERS=100000 npm run perf:seed' 2>&1 | grep -v "^ Container" | tail -8 | sed 's/^/  /'
echo "  lama seed: $(( $(date +%s) - t0 )) dtk"

hr "2. Web diarahkan ke ngajigaes_perf (hanya untuk uji ini)"
$DC up -d --no-deps --force-recreate app 2>&1 | tail -1
for i in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' ngajigaes-staging-app-1)" = healthy ] && break; sleep 2; done
echo "  app: $(docker inspect -f '{{.State.Health.Status}}' ngajigaes-staging-app-1)"
echo "-- sebelum beban (diam):"; docker stats --no-stream --format '  {{.Name}}  CPU {{.CPUPerc}}  RAM {{.MemUsage}}' | grep ngajigaes-staging | sort

hr "3. perf:run melalui proksi TLS (login 10 sesi, 1 pengguna dasar, 10 pengguna ringkasan, 10 pengguna campuran)"
SAMPLES="$W/hasil/stats-samples.txt"; : > "$SAMPLES"
( while true; do docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' | grep ngajigaes-staging >> "$SAMPLES"; sleep 1; done ) &
SAMPLER=$!
t0=$(date +%s)
$DC --profile perf run --rm --no-deps -T perf bash -c 'cd /srv/app && PERF_ITER="${PERF_ITER:-30}" npm run --silent perf:run' > "$W/hasil/perf-run.out" 2>&1; rc=$?
echo "  perf:run selesai dalam $(( $(date +%s) - t0 )) dtk, kode keluar $rc (0 = p95 <= 3000 ms dan nol galat)"
kill "$SAMPLER" 2>/dev/null; wait "$SAMPLER" 2>/dev/null
node -e '
const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8").replace(/^[^{]*/,""));
console.log("  sasaran p95 <= "+j.sasaran_p95_ms+" ms; lulus="+j.lulus+"; data: "+JSON.stringify(j.data));
console.log("  "+"skenario".padEnd(40)+"pengguna  permintaan   p50    p95    p99    maks  galat   rps");
for(const h of j.hasil) console.log("  "+h.skenario.padEnd(40)+String(h.pengguna).padStart(8)+String(h.permintaan).padStart(11)+String(h.p50).padStart(7)+String(h.p95).padStart(7)+String(h.p99).padStart(7)+String(h.max).padStart(8)+String(h.errors).padStart(7)+String(h.rps).padStart(7));
' "$W/hasil/perf-run.out" 2>&1 || tail -20 "$W/hasil/perf-run.out"
cp "$PERF_OUT"/ringkasan-100k-kontainer.json "$W/hasil/" 2>/dev/null

hr "4. CPU dan RAM kontainer selama uji (maksimum dari pengambilan contoh tiap ~1-2 dtk; CPU 100% = satu vCPU)"
awk '{
  cpu=$2; sub("%","",cpu);
  m=$3; u=1; if (m ~ /GiB/) u=1024; if (m ~ /KiB/) u=1/1024; sub(/[A-Za-z]+/,"",m); mem=m*u;
  n[$1]++; if (cpu+0>maxc[$1]) maxc[$1]=cpu+0; if (mem>maxm[$1]) maxm[$1]=mem; sumc[$1]+=cpu
} END { for (k in n) printf "  %-34s sampel %3d  CPU maks %7.1f%%  CPU rata-rata %6.1f%%  RAM maks %7.1f MiB\n", k, n[k], maxc[k], sumc[k]/n[k], maxm[k] }' "$SAMPLES" | sort

hr "5. RTO realistis: backup terenkripsi 100.000 order -> luar VPS -> restore ke database kosong -> verifikasi (OPERASI bagian 6)"
OFF=offsite:ngajigaes-backup/cuan-dashboard
DCO="$W/dc --profile nginx --profile ops"
t0=$(date +%s)
$DCO run --rm --no-deps -T -e DATABASE_URL="postgres://ngajigaes:$PGPW@db:5432/ngajigaes_perf" -e OFFSITE_REMOTE="$OFF/beban" --entrypoint /srv/deploy-scripts/backup-offsite.sh backup 2>&1 | grep -E "backup-offsite|ops-backup" | cut -c1-200 | sed 's/^/  /'
echo "  lama backup + unggah + verifikasi tujuan: $(( $(date +%s) - t0 )) dtk"
tmp="$W/kunci/sementara-beban.txt"; install -m 0400 -o 1000 -g 1000 "$W/kunci/pribadi.txt" "$tmp"
docker exec ngajigaes-staging-db-1 psql -U ngajigaes -d postgres -qAtc "drop database if exists ngajigaes_restore_beban with (force)"
t0=$(date +%s)
$DCO run --rm --no-deps -T -v "$tmp:/kunci/pribadi.txt:ro" -e AGE_IDENTITY_FILE=/kunci/pribadi.txt -e OFFSITE_REMOTE="$OFF/beban" \
  -e TARGET_URL="postgres://ngajigaes:$PGPW@db:5432/ngajigaes_restore_beban" --entrypoint /srv/deploy-scripts/restore-offsite.sh backup latest 2>&1 | grep -vE "Container ngajigaes|Config file" | cut -c1-200 | sed 's/^/  /'
echo "  WAKTU PULIH 100.000 order dari luar VPS: $(( $(date +%s) - t0 )) dtk (target PRD: <= 4 jam)"
rm -f "${tmp:?}"
docker exec ngajigaes-staging-db-1 psql -U ngajigaes -d postgres -qAtc "drop database if exists ngajigaes_restore_beban with (force)"

hr "6. Kembalikan web ke database staging"
$STAGING_DC up -d --no-deps --force-recreate app 2>&1 | tail -1
for i in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' ngajigaes-staging-app-1)" = healthy ] && break; sleep 2; done
echo "  app: $(docker inspect -f '{{.State.Health.Status}}' ngajigaes-staging-app-1)"
echo "selesai"
