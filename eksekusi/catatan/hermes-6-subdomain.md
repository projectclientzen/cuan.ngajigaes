# Hermes 6 · Pasang subdomain staging (nginx host + TLS)

Ditulis orchestrator 23 Des 2026. Nama subdomain diberikan pemilik lewat pesan perintah, **jangan ditulis ke repo** (aturan: tidak ada domain produksi, IP publik atau ID nyata di commit). Di file ini disebut `$STAGING_HOST`. Hasil ditulis di bagian "Hasil" (tanpa nama host dan IP; cukup "host pemilik"), push ke branch baru `hermes/subdomain-1`, jangan merge.

## Batas

- VPS juga menjalankan 5 situs produksi. Cek kelima situs (kode status) sebelum mulai, setelah `nginx reload`, dan di akhir. Bila ada yang berubah: kembalikan konfigurasi dari cadangan, `nginx -t`, reload, laporkan.
- **Jangan memperbarui kode aplikasi staging** di tugas ini. Staging harus tetap di `19a1ec1` sampai uji beban T3 (job `ad618db8b3f5`, 24 Des 00.30 WIB) selesai. Update ke main terbaru dilakukan sesudahnya, di tugas terpisah.
- Jangan mendaftarkan webhook di Scalev atau WooWa. Flag tetap: `APP_MODE=test`, `CONNECTORS_ENABLED=false`, `WOOWA_SEND_ENABLED=false`, `META_SYNC_ENABLED=false`, `ALERTS_ENABLED=false`.
- Jangan membuka port container ke internet; app tetap di `127.0.0.1:3120` (`deploy/docker-compose.vps-override.yml`).
- Jangan ubah server block situs lain.

## Langkah

1. **Cadangan:** `tar czf /root/arsip-hapus/nginx-sebelum-subdomain-$(date +%Y%m%d%H%M).tgz /etc/nginx`. Catat 5 situs produksi.
2. **DNS:** `dig +short A $STAGING_HOST` harus sama dengan IP publik VPS. Bila hasilnya IP Cloudflare (proxy oranye), berhenti dan minta pemilik mengubah ke "DNS only": di balik proxy, batas laju login dan webhook membaca IP Cloudflare, dan SSE bisa putus. Jangan tulis IP ke laporan, cukup "cocok/tidak cocok, proxied ya/tidak".
3. **Sertifikat:** `certbot certonly --nginx -d $STAGING_HOST` (plugin nginx membuat blok sementara). Bila certbot belum ada, pasang paket distro. Pastikan timer perpanjangan aktif (`systemctl list-timers | grep certbot`).
4. **Server block:** ikuti `deploy/nginx/host-staging.conf.example` langkah 1–4 dengan `STAGING_HOST=$STAGING_HOST`. Periksa `upstream ngajigaes_staging_app` menunjuk `127.0.0.1:3120`. `nginx -t` wajib lulus sebelum `systemctl reload nginx`.
5. **Env staging:** set `STAGING_HOST=$STAGING_HOST` di file env staging (bukan repo). Bila perubahan env butuh restart app, restart hanya container app staging; kode tetap `19a1ec1`.
6. **Verifikasi dari luar VPS bila bisa, kalau tidak dari VPS ke host publik:**
   - `curl -sI http://$STAGING_HOST/` → 301 ke https.
   - `curl -sI https://$STAGING_HOST/masuk` → 200, ada `Strict-Transport-Security` satu kali, sertifikat valid (`curl -v` tanpa `-k`).
   - `curl -s -o /dev/null -w '%{http_code}' https://$STAGING_HOST/api/webhooks/scalev` dengan POST kosong → ditolak (401/400/403), bukan 502.
   - `curl -sN --max-time 20 https://$STAGING_HOST/api/v1/events` tanpa sesi → 401 cepat (bukan menggantung).
   - Login di browser memakai akun pemilik staging (kata sandi dari berkas kredensial seed di VPS, jangan ditulis ke laporan). Pastikan bukan akun demo publik: `APP_MODE=test`, bukan `demo`.
7. **Keamanan:** pastikan seed staging tidak memakai sandi bawaan yang ada di repo, dan `/masuk` tidak menampilkan tombol akun demo. Bila ada, laporkan dan jangan lanjut membuka host ke publik (kembalikan server block, reload).
8. Cek 5 situs produksi lagi.

## Hasil

(diisi Hermes)
