#!/usr/bin/env bash
# Pemeriksaan produksi HANYA BACA, keluaran ringkas untuk disalin sebagai bukti. Tidak mencetak rahasia, host atau PII.
# shellcheck disable=SC2317,SC2016  # butir17 dipanggil lewat vonis; variabel dikembangkan di dalam kontainer
#   deploy/scripts/cek-produksi.sh        keluar 0 bila tidak ada GAGAL
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
[ -f env.production ] || { echo "DITOLAK: env.production tidak ada" >&2; exit 1; }
unset NG_TAG
DC=(docker compose --env-file env.production)
[ -f env.ops.production ] && DC+=(--env-file env.ops.production)
DC+=(-f docker-compose.production.yml)
proksi="$(docker ps -aq --filter label=com.docker.compose.project=ngajigaes-produksi --filter label=com.docker.compose.service=proksi-keluar)" && ada=ya || ada=tidak-diketahui
[ -z "$proksi" ] || DC+=(-f docker-compose.batas-egress.yml)
DC+=(--profile ops)
GAGAL=0

nilai() { grep "^$1=" env.production | tail -1 | cut -d= -f2-; }
vonis() { if "$@"; then VONIS=LULUS; else VONIS=GAGAL; GAGAL=1; fi; }
sql() { "${DC[@]}" exec -T db psql -v ON_ERROR_STOP=1 -U ngajigaes -d ngajigaes_prod -Atc "$1" </dev/null 2>/dev/null; }
bool() { case "$1" in true | false) echo "$1" ;; '') echo kosong ;; *) echo "set-bukan-boolean" ;; esac; }

echo "CEK PRODUKSI $(date -u +%Y-%m-%dT%H:%MZ)"
kotor=bersih; [ -z "$(git status --porcelain 2>/dev/null)" ] || kotor=KOTOR
echo "hash: $(git rev-parse --short HEAD 2>/dev/null || echo '?') ($kotor)"

baris="APP_MODE=$(nilai APP_MODE | grep -xE 'live|test|demo' || echo '?')"
for k in CONNECTORS_ENABLED META_SYNC_ENABLED WOOWA_SEND_ENABLED ALERTS_ENABLED META_PURCHASE_VALUE_VALIDATED; do baris+=" $k=$(bool "$(nilai $k)")"; done
echo "flag env: $baris"
baris=""
for k in SCALEV_API_KEY SCALEV_WEBHOOK_SIGNING_SECRET META_ACCESS_TOKEN META_GRAPH_VERSION META_AD_ACCOUNT_IDS; do
  if [ -n "$(nilai $k)" ]; then baris+=" $k=set"; else baris+=" $k=kosong"; fi
done
echo "konektor:$baris"
baris=""
for k in WOOWA_API_KEY WOOWA_WEBHOOK_TOKEN SESSION_SECRET MFA_ENCRYPTION_KEY IDENTITY_KEY; do
  if [ -n "$(nilai $k)" ]; then baris+=" $k=set"; else baris+=" $k=kosong"; fi
done
echo "rahasia:$baris"

echo "kontainer: $("${DC[@]}" ps -a --format '{{.Service}}={{.State}}({{.ExitCode}}){{if .Health}}/{{.Health}}{{end}}' </dev/null 2>/dev/null | tr '\n' ' ')"

# WooWa: mati | baca saja | kirim. Dibaca dari env.production DAN kontainer berjalan (berkas bisa diubah tanpa `up`).
# Kirim hanya lulus dengan WOOWA_KIRIM_DIIZINKAN=ya (izin tertulis pemilik); tahap 1 tidak pernah memakainya.
nyala() { case "$1" in true | 1) return 0 ;; *) return 1 ;; esac; }
kirim=; kunci=; token=; salah=()
nyala "$(nilai WOOWA_SEND_ENABLED)" && kirim=ya
[ -z "$(nilai WOOWA_API_KEY)" ] || kunci=ya
t="$(nilai WOOWA_WEBHOOK_TOKEN)"; toko="$(nilai WOOWA_WEBHOOK_STORE)"
[ -z "$t" ] || token=ya
for s in app worker worker-woowa; do
  c="$("${DC[@]}" exec -T "$s" sh -c 'echo "${WOOWA_SEND_ENABLED:-false},${WOOWA_API_KEY:+set},${WOOWA_WEBHOOK_TOKEN:+set},${WOOWA_WEBHOOK_STORE:+set}"' </dev/null 2>/dev/null)"
  IFS=, read -r ck cu ct cs <<<"$c"
  [ -n "$c" ] || { salah+=("kontainer $s tidak terbaca"); continue; }
  nyala "$ck" && kirim=ya
  [ -z "$cu" ] || kunci=ya
  [ "$s" != app ] || { app_token="$ct"; app_toko="$cs"; }
done
[ -z "${app_token:-}" ] || token=ya
if [ -n "$kirim" ]; then
  mode=kirim
  [ "${WOOWA_KIRIM_DIIZINKAN:-}" = ya ] || salah+=("kirim menyala tanpa izin pemilik")
else
  mode=mati; [ -z "$token" ] || mode="baca saja"
  [ -z "$kunci" ] || salah+=("WOOWA_API_KEY terisi")
fi
if [ -n "$token" ]; then
  [ -n "$t" ] && [ "${app_token:-}" = set ] || salah+=("env.production dan kontainer app beda, buat ulang app")
  [ -z "$t" ] || [ "${#t}" -ge 32 ] || salah+=("token kurang dari 32 karakter")
  # Kode toko yang salah membuat balasan diabaikan tanpa peringatan.
  [ -n "$toko" ] && [ "${app_toko:-}" = set ] && sql "select code from stores where status = 'active'" | grep -qxF -- "$toko" ||
    salah+=("WOOWA_WEBHOOK_STORE bukan kode toko aktif atau belum di app")
fi
if [ "${#salah[@]}" = 0 ]; then echo "woowa: mode=$mode LULUS"; else GAGAL=1; echo "woowa: mode=$mode GAGAL ($(IFS=';'; echo "${salah[*]}"))"; fi

# Kontainer proksi bisa tertinggal setelah `up` tanpa berkasnya, jadi periksa kedua worker benar-benar lewat proksi.
if [ "$ada" != ya ]; then
  echo "egress: status batas-egress tidak terbaca GAGAL"; GAGAL=1
elif [ -z "$proksi" ]; then
  echo "egress: batas-egress tidak terpasang"
else
  vonis test "$("${DC[@]}" exec -T worker printenv HTTPS_PROXY </dev/null 2>/dev/null)" = "http://proksi-keluar:3128"
  w="$VONIS"
  vonis test "$("${DC[@]}" exec -T worker-woowa printenv HTTPS_PROXY </dev/null 2>/dev/null)" = "http://proksi-keluar:3129"
  echo "egress: batas-egress terpasang, worker lewat proksi $w, worker-woowa lewat proksi $VONIS"
fi

# Sekaligus membuat web membuka koneksi database untuk butir 17.
h="$(curl -s --max-time 10 http://127.0.0.1:3130/api/v1/health 2>/dev/null)"
vonis grep -qE '"status" *: *"ok"' <<<"$h"
echo "health: $VONIS"

b="$("${DC[@]}" run --rm --no-deps -T --entrypoint sh backup -c '
echo "rahasia $(printenv SCALEV_API_KEY SCALEV_WEBHOOK_SIGNING_SECRET META_ACCESS_TOKEN WOOWA_API_KEY WOOWA_WEBHOOK_TOKEN SESSION_SECRET MFA_ENCRYPTION_KEY IDENTITY_KEY | grep -c .)"
f=$(ls -t /backup/*.dump.age 2>/dev/null | head -1)
[ -z "$f" ] || echo "umur $(( ($(date +%s) - $(stat -c %Y "$f")) / 3600 ))"' </dev/null 2>/dev/null)"
n="$(awk '$1=="rahasia"{print $2}' <<<"$b")"
vonis test "$n" = 0
echo "butir 12 (backup tanpa rahasia konektor/aplikasi): ${n:-?} $VONIS"
u="$(awk '$1=="umur"{print $2}' <<<"$b")"
maks="$(nilai OPS_BACKUP_MAX_AGE_HOURS)"; maks="${maks:-26}"
vonis test -n "$u" -a "${u:-999999}" -le "$maks"
echo "backup terakhir: ${u:-tidak ada} jam (batas $maks) $VONIS"

# Alarm umur backup dibaca worker, bukan layanan backup: periksa volume dari dalam kontainer itu.
w="$("${DC[@]}" exec -T worker sh -c 'd=/var/backups/ngajigaes
echo "id $(id)"
echo "dir $(ls -ld $d 2>&1)"
if [ -r $d ] && [ -x $d ]; then
  echo "berkas $(ls $d/*.dump.age 2>/dev/null | wc -l)"
  f=$(ls -t $d/*.dump.age 2>/dev/null | head -1)
  [ -z "$f" ] || echo "umur $(( ($(date +%s) - $(stat -c %Y "$f")) / 3600 ))"
fi' </dev/null 2>/dev/null)"
bagian() { sed -n "s/^$1 //p" <<<"$w"; }
j="$(bagian berkas | tr -d ' ')"; uw="$(bagian umur)"
vonis test "${j:-0}" -gt 0
echo "backup di worker: $(bagian id); $(bagian dir); *.dump.age ${j:-tidak terbaca}, terbaru ${uw:-?} jam $VONIS"

peran="$(sql "select rolname, rolsuper from pg_roles where rolname in ('ngajigaes_app','ngajigaes_worker') order by 1" | tr '\n' ' ')"
konek="$(sql "select usename, count(*) from pg_stat_activity where datname = 'ngajigaes_prod' and backend_type = 'client backend' and pid <> pg_backend_pid() group by 1 order by 1" | tr '\n' ' ')"
butir17() {
  [ "$peran" = "ngajigaes_app|f ngajigaes_worker|f " ] &&
    [[ "$konek" =~ ^ngajigaes_app\|[0-9]+\ ngajigaes_worker\|[0-9]+\ $ ]]
}
vonis butir17
echo "butir 17 (bukan superuser): peran ${peran:-?}; koneksi ${konek:-?}; $VONIS"

a="$(sql "select count(*) from orders where ordered_at > now() - interval '7 days'")"
p="$(sql "select count(*) from orders where paid_at > now() - interval '7 days'")"
i="$(sql "select count(*) from ad_insights where report_date > (now() at time zone 'Asia/Jakarta')::date - 7")"
echo "7 hari: order ${a:-?}, order lunas ${p:-?}, baris insight ${i:-?}"
if s="$(sql "select to_char(max(s.finished_at) at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') from sync_runs s join connections c on c.id = s.connection_id where c.provider = 'meta' and s.status = 'succeeded'")"; then
  echo "sinkron Meta sukses terakhir: ${s:-belum pernah}${s:+ WIB}"
else
  echo "sinkron Meta sukses terakhir: ?"
fi

if [ "$GAGAL" = 0 ]; then echo "HASIL: tanpa GAGAL"; else echo "HASIL: ADA GAGAL"; fi
exit "$GAGAL"
