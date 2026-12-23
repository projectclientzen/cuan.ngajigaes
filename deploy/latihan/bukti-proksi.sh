#!/usr/bin/env bash
# Latihan L2: bukti proksi TLS (nginx atau Caddy) di depan stack staging lokal. Hanya membaca/mengirim ke stack lokal.
#   LATIHAN_DIR=... PROXY=nginx|caddy ./bukti-proksi.sh [sse|xff|port|semua]
# Syarat: stack sudah naik (`$LATIHAN_DIR/dc --profile <proxy> up -d`) dan seed sudah dijalankan, sandi di $LATIHAN_DIR/seedpw.
# Keluaran ke stdout; nilai cookie sesi disamarkan. Tidak ada rahasia yang dicetak.
set -uo pipefail
W="${LATIHAN_DIR:?LATIHAN_DIR}"; PROXY="${PROXY:-nginx}"; WHAT="${1:-semua}"
H="$(grep '^STAGING_HOST=' "$W/env.staging" | cut -d= -f2)"
CA="$W/certs/fullchain.pem"
DC="$W/dc --profile $PROXY"
NET="ngajigaes-staging_edge"
PW="$(cat "$W/seedpw")"
cv() { curl -sS --noproxy '*' --cacert "$CA" --resolve "$H:443:127.0.0.1" "$@"; }
now() { date +%s.%N; }
redact() { sed -E 's/(ng_session=)[^;]+/\1<disamarkan>/I'; }
hr() { echo; echo "=== $*"; }

# Akun marketing: owner wajib MFA sejak R-48, sesi owner tanpa kode dialihkan ke /masuk/mfa dan SSE menjawab 403.
cookie() {
  cv -si -X POST "https://$H/api/v1/session" -H 'content-type: application/json' \
    -d "{\"login\":\"marketing@ngajigaes.test\",\"password\":\"$PW\"}" | tr -d '\r' | sed -n 's/^set-cookie: \(ng_session=[^;]*\).*/\1/Ip' | head -1
}

bukti_sse() {
  hr "L2(a) SSE lewat $PROXY: event hello seketika, heartbeat tanpa berkelompok (waktu relatif terhadap permintaan, detik)"
  local c; c="$(cookie)"; [ -n "$c" ] || { echo "GAGAL login"; return 1; }
  local t0; t0="$(now)"
  # --no-buffer: curl menulis tiap potongan segera. Setiap baris diberi cap waktu saat DITERIMA.
  local tmp; tmp="$(mktemp)"
  timeout "${SSE_SECONDS:-50}" curl -sSN --noproxy '*' --cacert "$CA" --resolve "$H:443:127.0.0.1" -H "Cookie: $c" -H 'Accept: text/event-stream' "https://$H/api/v1/events" 2>&1 |
    while IFS= read -r line; do
      awk -v a="$(now)" -v b="$t0" -v l="$line" 'BEGIN{printf "%8.3f  %s\n", a-b, l}'
    done | tee "$tmp"
  echo "--- hello pada t=$(awk '/event: hello/{print $1; exit}' "$tmp") dtk; selisih antar-heartbeat (dtk):"
  awk '/event: heartbeat/{ if (p) printf "  %.3f\n", $1-p; else printf "  heartbeat pertama pada %.3f\n", $1; p=$1 }' "$tmp"
  rm -f "$tmp"
}

bukti_sse_header() {
  local c; c="$(cookie)"
  echo "--- header respons SSE:"
  timeout 3 curl -sSNi --noproxy '*' --cacert "$CA" --resolve "$H:443:127.0.0.1" -H "Cookie: $c" "https://$H/api/v1/events" 2>&1 | tr -d '\r' | sed -n '1,/^$/p'
}

kontrol_buffer() {
  hr "Kontrol negatif: proksi yang SENGAJA salah (gzip + buffering menyala) harus TERDETEKSI oleh uji yang sama: tidak ada baris yang tiba"
  local c; c="$(cookie)"
  docker rm -f ng-nginx-buffer >/dev/null 2>&1
  docker run -d --name ng-nginx-buffer --network "$NET" -p 127.0.0.1:8081:8081 \
    -v "$(cd "$(dirname "$0")" && pwd)/nginx-buffer-sengaja.conf:/etc/nginx/conf.d/default.conf:ro" nginx:1.27-alpine >/dev/null
  sleep 2
  local t0; t0="$(now)"
  timeout "${KONTROL_SECONDS:-20}" curl -sSN --compressed --noproxy '*' -H "Cookie: $c" http://127.0.0.1:8081/api/v1/events 2>&1 |
    while IFS= read -r line; do awk -v a="$(now)" -v b="$t0" -v l="$line" 'BEGIN{printf "%8.3f  %s\n", a-b, l}'; done
  echo "--- selesai ${KONTROL_SECONDS:-20} dtk. Tanpa baris di atas = event tertahan di proksi (hello dan heartbeat 15 dtk seharusnya sudah tampil)"
  docker rm -f ng-nginx-buffer >/dev/null 2>&1
}

bukti_xff() {
  hr "L2(b) X-Forwarded-For ditimpa proksi ($PROXY): 26 login gagal dengan nama berbeda dan XFF palsu berbeda"
  $DC exec -T db psql -U ngajigaes -d ngajigaes_staging -qAtc "delete from auth_attempts" >/dev/null
  echo "tiap permintaan: login tak ada ke-N, X-Forwarded-For: palsu (10.99.N.N, 203.0.113.N). Batas per alamat klien = 20 gagal."
  local i code out=""
  for i in $(seq 1 26); do
    code="$(cv -o /dev/null -w '%{http_code}' -X POST "https://$H/api/v1/session" -H 'content-type: application/json' \
      -H "X-Forwarded-For: 10.99.$i.$i, 203.0.113.$i" -d "{\"login\":\"tak-ada-$i@ngajigaes.test\",\"password\":\"salah-$i\"}")"
    out="$out $i:$code"
  done
  echo "via proksi   :$out"
  echo "(harapan: 401 untuk 1-20, lalu 429 mulai ke-21 karena alamat nyata sama; XFF palsu tidak membuat alamat 'baru')"
  $DC exec -T db psql -U ngajigaes -d ngajigaes_staging -qAtc "delete from auth_attempts" >/dev/null

  echo "kontrol: langsung ke aplikasi (tanpa proksi) dari jaringan edge, XFF palsu berbeda tiap permintaan"
  docker run --rm --network "$NET" --entrypoint node -v "$(cd "$(dirname "$0")" && pwd)/xff-langsung.mjs:/tmp/x.mjs:ro" ngajigaes-worker:staging /tmp/x.mjs
  $DC exec -T db psql -U ngajigaes -d ngajigaes_staging -qAtc "delete from auth_attempts" >/dev/null
}

bukti_port() {
  hr "L2(c) cookie Secure, HSTS, port tidak terbuka"
  echo "--- Set-Cookie dan HSTS pada login (nilai sesi disamarkan):"
  cv -si -X POST "https://$H/api/v1/session" -H 'content-type: application/json' \
    -d "{\"login\":\"marketing@ngajigaes.test\",\"password\":\"$PW\"}" | tr -d '\r' | grep -iE '^(HTTP|set-cookie|strict-transport)' | redact
  echo "--- HSTS pada halaman biasa, SSE dan 404:"
  for p in /masuk /api/v1/events /tidak-ada; do printf '%-18s ' "$p"; cv -sI "https://$H$p" | tr -d '\r' | awk 'BEGIN{h="(tanpa HSTS)"} /^HTTP/{s=$0} tolower($0) ~ /^strict-transport-security/{h=$0} END{print s " | " h}'; done
  echo "--- jumlah header Strict-Transport-Security per respons (harus 1, satu sumber = proksi):"
  for p in /masuk /api/v1/events /tidak-ada; do
    local n; n="$(cv -sI --max-time 5 "https://$H$p" 2>/dev/null | grep -ci '^strict-transport-security:')"
    if [ "$n" = 1 ]; then echo "  $p: 1 OK"; else echo "  $p: $n GAGAL"; GAGAL=1; fi
  done
  echo "--- http:80 dialihkan ke https:"
  curl -sSI --noproxy '*' "http://127.0.0.1/masuk" -H "Host: $H" | tr -d '\r' | grep -iE '^(HTTP|location)'
  echo "--- Host tak dikenal ditolak:"
  curl -sS --noproxy '*' -k --resolve "lain.test:443:127.0.0.1" "https://lain.test/masuk" -o /dev/null -w 'kode=%{http_code}\n' 2>&1 | tail -1; echo '  (kode=000 dan kegagalan handshake = ssl_reject_handshake aktif untuk SNI selain staging)'
  echo "--- port yang diterbitkan compose (hanya proksi):"
  $DC ps -a --format '  {{.Service}}: {{if .Publishers}}{{range .Publishers}}{{if .PublishedPort}}{{.URL}}:{{.PublishedPort}}->{{.TargetPort}} {{end}}{{end}}{{end}}' 
  echo "--- port TCP yang mendengarkan di host (/proc/net/tcp; dari stack ini hanya 80 dan 443 yang diharapkan):"
  { awk 'NR>1 && $4=="0A"{n=split($2,a,":"); print a[n]}' /proc/net/tcp /proc/net/tcp6 2>/dev/null | sort -u | while read -r hx; do printf '  port %d\n' "0x$hx"; done; } | sort -u -k2 -n
  local ip; ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  echo "--- sambungan ke alamat host ($ip) dan loopback; harapan: 80/443 terbuka, 3100 dan 5432 DITOLAK:"
  for a in 127.0.0.1 "$ip"; do for p in 80 443 3100 5432; do
    if timeout 2 bash -c "exec 3<>/dev/tcp/$a/$p" 2>/dev/null; then echo "  $a:$p TERBUKA"; else echo "  $a:$p ditolak/tertutup"; fi
  done; done
  echo "--- dari kontainer di jaringan Docker LAIN (bukan jaringan compose): nama layanan tidak dikenal dan IP db/app tidak terjangkau:"
  local dbip appip
  dbip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' ngajigaes-staging-db-1 | awk '{print $1}')"
  appip="$(docker inspect -f '{{(index .NetworkSettings.Networks "'"$NET"'").IPAddress}}' ngajigaes-staging-app-1)"
  docker run --rm --entrypoint node ngajigaes-worker:staging -e '
    const net=require("net");
    const tryc=(h,p)=>new Promise(r=>{const s=net.connect({host:h,port:p,timeout:2000});s.on("connect",()=>{s.destroy();r("TERBUKA")});s.on("timeout",()=>{s.destroy();r("timeout (tertutup)")});s.on("error",e=>r("ditolak: "+e.code))});
    (async()=>{for(const [h,p] of [["db",5432],["app",3100],["'"$dbip"'",5432],["'"$appip"'",3100]]) console.log("  "+h+":"+p+" -> "+await tryc(h,p));})()'
  echo "--- jaringan backend internal: worker tidak punya jalur keluar (gagal keluar = benar):"
  $DC exec -T worker node -e 'fetch("https://example.com",{signal:AbortSignal.timeout(4000)}).then(r=>console.log("  TERJANGKAU "+r.status)).catch(e=>console.log("  tidak terjangkau: "+(e.cause?.code||e.name)))'
  echo "--- docker network inspect (backend internal?):"
  docker network inspect ngajigaes-staging_backend -f '  internal={{.Internal}}'
}

case "$WHAT" in
  sse) bukti_sse_header; bukti_sse;;
  xff) bukti_xff;;
  port) bukti_port;;
  kontrol) kontrol_buffer;;
  semua) bukti_port; bukti_xff; bukti_sse_header; bukti_sse; kontrol_buffer;;
esac
exit "${GAGAL:-0}"
