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

Hash uji: `af1a8be219445731fa1ed25901636e78ed54f0a6` (origin/main-g5fjx8 terbaru, memuat `379176c`).

### 1. Cadangan

- `tar czf /root/arsip-hapus/nginx-sebelum-subdomain-202612230936.tgz /etc/nginx` — selesai (7722 byte).
- 5 situs produksi sebelum mulai: `307 / 307 / 200 / 307 / 307` (stabil).

### 2. DNS

- `dig +short A $STAGING_HOST` → **cocok** dengan IP publik VPS. **Tidak proxied** (Cloudflare oranye tidak aktif), jadi batas laju login dan SSE bekerja normal. Nama host dan IP tidak ditulis di laporan ini.

### 3. Sertifikat

- `certbot` belum terpasang → dipasang dari paket distro (`certbot 2.9.0` + `python3-certbot-nginx`, Ubuntu 24.04).
- `certbot certonly --nginx -d $STAGING_HOST` **berhasil**. Sertifikat valid, kedaluwarsa **2027-03-23**.
- Timer perpanjangan: **`certbot.timer` aktif**, jadwal berikutnya 2026-12-23 21:06 WIB.

### 4. Server block nginx

- Dibuat dari `deploy/nginx/host-staging.conf.example` dengan `STAGING_HOST` = host pemilik → `/etc/nginx/sites-available/ngajigaes-staging`, symlink ke `sites-enabled`.
- `upstream ngajigaes_staging_app` menunjuk `127.0.0.1:3120` (sesuai override, container tidak membuka port ke internet).
- Snippet `/etc/nginx/snippets/proxy-headers.conf` belum ada di host; dibuat dari `deploy/nginx/proxy-headers.conf` di repo (X-Forwarded-For ditimpa `$remote_addr`).
- **Penyesuaian kompatibilitas:** nginx host versi **1.24.0** menolak direktif `http2 on;` (butuh ≥1.25.1). Diganti ke bentuk lama `listen 443 ssl http2;`. `nginx -t` **lulus**.
- `systemctl reload nginx` → **OK**. 5 situs produksi setelah reload: `307 / 307 / 200 / 307 / 307` — tidak berubah.

### 5. Env staging

- `STAGING_HOST` di file env staging sebelumnya masih placeholder; diisi host pemilik (file di VPS, **tidak masuk repo**).
- Hanya container app staging yang di-restart. **Kode staging tetap `19a1ec1`** (diverifikasi dengan `git rev-parse HEAD` sebelum dan sesudah). Flag tetap: `APP_MODE=test`, `CONNECTORS_ENABLED=false`, `META_SYNC_ENABLED=false`, `WOOWA_SEND_ENABLED=false`, `ALERTS_ENABLED=false`.

### 6. Verifikasi

- `curl -sI http://$STAGING_HOST/` → **301** ke https.
- `curl -sI https://$STAGING_HOST/masuk` → **200**, `Strict-Transport-Security` muncul **1 kali**, sertifikat valid tanpa `-k` (`ssl_verify=0`).
- POST kosong ke `/api/webhooks/orderscalev` → **415**; ke `/api/webhooks/scalev/<uuid>` → **415**. Bukan 502, jadi proksi ke app hidup. (Catatan: rute webhook Scalev memakai path `/api/webhooks/orderscalev` atau `/api/webhooks/scalev/<id koneksi>`; `/api/webhooks/scalev` tanpa segmen tambahan memang 404.)
- `curl -sN https://$STAGING_HOST/api/v1/events` tanpa sesi → **401 dalam 0,25 detik** (tidak menggantung).
- Login browser dengan akun pemilik staging: **tidak bisa diverifikasi** — lihat temuan keamanan di bawah.

### 7. Temuan keamanan (penting)

- Seed staging membuat 7 akun berdomain `.test` dengan sandi **acak** (`randomBytes`), ditulis ke `.pgdata/seed-credentials.json` mode 600 dan diabaikan git. **Berkas itu tidak ada** di staging (`/srv/ngajigaes-staging` maupun di dalam container app), dan `NG_SEED_PASSWORD` tidak diisi di env staging.
- Akibatnya: sandi ketujuh akun staging **tidak diketahui siapa pun**, termasuk pemilik. `/masuk` **tidak** menampilkan tombol akun demo dan tidak membocorkan login contoh — jadi tidak ada kredensial bawaan repo yang terbuka ke publik.
- Artinya host aman dibuka (tidak ada akun demo publik, tidak ada sandi bawaan repo), tetapi **login belum bisa dilakukan** sampai pemilik mengatur sandi lewat prosedur di server (`npm run aktivasi:atur-sandi`, dijalankan interaktif di terminal — sandi tidak lewat pipa/berkas). Ini pekerjaan pemilik, bukan bagian tugas ini.

### 8. Situs produksi di akhir

- `307 / 307 / 200 / 307 / 307` — **sama seperti sebelum mulai**.
- Staging tetap `19a1ec1`, menunggu T3 malam ini (job `ad618db8b3f5`, 24 Des 00.30 WIB).
