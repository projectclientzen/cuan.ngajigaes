# Operasi NgajiGaes: staging, TLS, SSE, backup, pemantauan, pemulihan, rollback

Dokumen ini untuk orang yang memasang aplikasi di VPS. Hanya bagian yang bertanda **teruji lokal** sudah dijalankan; sisanya adalah rancangan yang **belum diuji di VPS atau proksi nyata**. Tidak ada deployment, DNS atau akun asli yang dibuat dalam pekerjaan P7. Status kesiapan ada di [KESIAPAN.md](KESIAPAN.md).

## 1. Lingkungan dan pemisahan staging

| | Staging | Produksi |
|---|---|---|
| Tujuan | uji penerimaan, latihan pemulihan, uji konektor dengan akun uji | pemakaian tim |
| `APP_MODE` | `test` (data sintetis dari `db:seed:test`) | `live` |
| PostgreSQL | instance atau database sendiri (`ngajigaes_staging`) | instance sendiri, backup di luar VPS |
| Domain dan TLS | subdomain sendiri (mis. `staging.<domain>`), sertifikat sendiri | domain produksi |
| `SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `IDENTITY_KEY` | nilai berbeda | nilai berbeda, tidak pernah disalin ke staging |
| Rahasia konektor (token Meta, rahasia webhook Scalev, sesi WooWa) | hanya akun uji | akun asli, disimpan sebagai `secret_ref` di server |
| `CONNECTORS_ENABLED` | `false` sampai validasi Hermes/WooWa/Scalev | `true` hanya setelah izin pemilik per sumber |
| `WOOWA_SEND_ENABLED` | `false` | `false` sampai mandat, nomor uji dan persetujuan eksplisit |
| `META_SYNC_ENABLED` | `false` kecuali akun uji disetujui | `true` setelah H01–H10 lulus |

Aturan keras: data produksi tidak pernah dipulihkan ke staging tanpa anonimisasi; token produksi tidak pernah ada di staging; `APP_MODE=live` menolak jalan tanpa konfigurasi wajib dan tidak pernah jatuh ke demo (diuji di `tests/unit/env.test.ts`). Akun demo tidak dipakai di produksi.

Urutan pasang produksi di VPS: [deploy/README-produksi.md](../deploy/README-produksi.md).

## 2. Proses yang berjalan

| Proses | Perintah | Catatan |
|---|---|---|
| Web | `npm run build` lalu `next start -H 127.0.0.1 -p 3100` | Hanya loopback. Selalu di belakang reverse proxy. |
| Worker utama | `npm run worker` | Antrean inbox, outbox, rekonsiliasi Scalev, penjadwal Meta (jika `META_SYNC_ENABLED`), pascapembelian. |
| Worker CRM | `npm run worker:crm` | Timer alur, pemicu dan pengiriman pesan alur ke antrean. |
| Worker WooWa | `npm run worker:woowa` | Pengendali pengiriman. Tetap menolak kirim selama `WOOWA_SEND_ENABLED=false`. |
| PostgreSQL | layanan sistem | Versi 14 atau lebih baru. Diuji lokal dengan 16. |

Contoh unit systemd (satu per proses; sesuaikan jalur, pengguna tanpa hak istimewa, `EnvironmentFile` di luar repositori dengan mode 0600; worker menimpa `DATABASE_URL` lewat `env.worker`, lihat `deploy/systemd/`):

```ini
[Unit]
Description=NgajiGaes worker
After=network-online.target postgresql.service
[Service]
User=ngajigaes
WorkingDirectory=/srv/ngajigaes/app
EnvironmentFile=/etc/ngajigaes/env
EnvironmentFile=/etc/ngajigaes/env.worker
ExecStart=/usr/bin/npm run worker
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
```

Worker aman dihentikan: pekerjaan yang sudah diklaim dikembalikan ke antrean, dan pekerjaan `running` yang macet dikembalikan oleh `requeueStale`. Jalankan migrasi sebelum memulai ulang web dan worker (bagian 8).

**Peran database (migrasi 1160).** Web tidak pernah memakai superuser. Tabel hak dan batas waktu ada di [KEAMANAN.md](KEAMANAN.md) bagian 3k.

| Proses | Variabel | Peran |
|---|---|---|
| `db:roles` (sebelum migrasi pertama, sesudah restore, saat ganti sandi) | `ADMIN_DATABASE_URL`, `NG_MIGRATE_DB_PASSWORD`, `NG_APP_DB_PASSWORD`, `NG_WORKER_DB_PASSWORD` | superuser |
| `db:migrate`, `db:seed:test` | `MIGRATE_DATABASE_URL` (seed: `DATABASE_URL`) | `ngajigaes_migrate` |
| web, backup | `DATABASE_URL` | `ngajigaes_app` |
| tiga worker | `DATABASE_URL` | `ngajigaes_worker` |

Grant dipasang otomatis oleh `db:roles` dan oleh runner sesudah migrasi baru, termasuk tabel agregat 0970/0971; tidak ada `GRANT` manual. Perintah satu kali yang butuh DDL (mis. `perf:seed`) memakai superuser di database uji, bukan lewat web atau worker. Agregat boleh dikosongkan kapan saja (`DELETE FROM agg_days;`) dan wajib dikosongkan setelah memuat data dengan trigger dimatikan. Di lokal (`db:up`) semuanya tetap satu `DATABASE_URL`.

## 3. TLS dan reverse proxy (teruji lokal dengan TLS self-signed; belum di VPS nyata)

Aplikasi hanya mendengarkan `127.0.0.1`. Proksi yang menghentikan TLS dan meneruskan ke `127.0.0.1:3100`. Dua hal harus benar:

1. **SSE tanpa buffering.** Aliran `/api/v1/events` mengirim `text/event-stream`, heartbeat tiap 15 detik, dan sudah memberi `Cache-Control: no-store, no-transform` dan `X-Accel-Buffering: no`. Proksi tidak boleh mem-buffer, mengompres atau memutus koneksi diam sebelum heartbeat berikutnya.
2. **Alamat klien.** Aplikasi memakai entri **terakhir** `X-Forwarded-For` (`src/server/auth-keys.ts`) untuk pembatasan laju login. Proksi harus menimpa header itu dengan alamat sambungan nyata, bukan menambahkan ke nilai kiriman klien.

Status (19 Des 2026, Agen L): konfigurasi nyata ada di `deploy/nginx/` dan `deploy/caddy/` dan dilatih di Docker lokal dengan sertifikat self-signed. Hasil di [bukti-ops/fase1-latihan](bukti-ops/fase1-latihan/README.md): SSE `hello` seketika dan heartbeat tiap ~15 dtk tanpa berkelompok (nginx dan Caddy; kontrol dengan proksi salah terdeteksi), XFF ditimpa (26 login gagal berforgery: 429 mulai ke-21; tanpa proksi tidak pernah 429), cookie `Secure; HttpOnly`, HSTS di semua respons, port 5432 dan 3100 tidak terbit. **Koreksi snippet**: `add_header` dan `proxy_set_header` tidak diwarisi ke `location` yang mendefinisikan sendiri, sehingga snippet di bawah kehilangan HSTS di lokasi SSE dan header proksi bila `proxy_set_header` ditambah di lokasi itu. Pakai berkas di `deploy/nginx/` (header proksi di `proxy-headers.conf`, di-include di tiap location). Yang tetap harus diulang di VPS nyata: sertifikat Let's Encrypt/ACME dan pembaruannya, pemeriksaan port dari internet, dan UFW (port yang diterbitkan Docker melewati UFW).

Nginx (rancangan awal; versi teruji ada di `deploy/nginx/staging.conf.template`):

```nginx
server {
  listen 443 ssl;
  http2 on;
  server_name app.example.com;
  ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;
  add_header Strict-Transport-Security "max-age=31536000" always;

  client_max_body_size 512k;                    # webhook dibatasi 256 KiB di aplikasi; ekspor CSV tidak diunggah
  proxy_set_header Host              $host;
  proxy_set_header X-Real-IP         $remote_addr;
  proxy_set_header X-Forwarded-For   $remote_addr;   # menimpa, bukan $proxy_add_x_forwarded_for
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_http_version 1.1;

  location = /api/v1/events {                   # SSE
    proxy_pass http://127.0.0.1:3100;
    proxy_buffering off;
    proxy_cache off;
    gzip off;
    proxy_set_header Connection "";
    proxy_read_timeout 1h;                      # jauh di atas heartbeat 15 dtk; klien menyambung ulang sendiri
    add_header X-Accel-Buffering no;
  }
  location /api/webhooks/ {                     # Scalev (dan WooWa kelak): batasi laju, jangan cache
    limit_req zone=webhooks burst=40 nodelay;
    proxy_pass http://127.0.0.1:3100;
  }
  location / { proxy_pass http://127.0.0.1:3100; }
}
# di blok http: limit_req_zone $binary_remote_addr zone=webhooks:10m rate=20r/s;
# di blok http: server dengan port 80 hanya mengalihkan ke https.
```

Caddy (setara): `reverse_proxy 127.0.0.1:3100 { flush_interval -1 }` untuk `/api/v1/events`, TLS otomatis. Cara memeriksa setelah dipasang: `curl -N https://app.example.com/api/v1/events` dengan cookie sesi harus mencetak `event: hello` seketika dan `: heartbeat` kira-kira tiap 15 detik. Bila baris baru datang berkelompok, ada buffering di antara klien dan aplikasi. Uji ini wajib diulang di staging VPS sebelum produksi. Teruji lokal: perilaku aplikasi (`tests/integration/live-stream.test.ts`, `live-u15.test.ts`) dan jalur lewat proksi dalam kontainer (bukti-ops/fase1-latihan).

Setelah TLS: pastikan sesi memakai cookie `Secure`, jalankan `curl -sI` untuk memeriksa HSTS, dan pastikan port PostgreSQL dan 3100 tidak terbuka ke internet (firewall hanya 80/443 dan SSH).

## 4. Backup terenkripsi (teruji lokal, termasuk jadwal dan unggah ke penyimpanan tiruan di luar VPS)

Target PRD 18: backup harian di luar VPS, latihan pemulihan bulanan, pemulihan ≤ 4 jam, kehilangan data ≤ 24 jam. Backup harian memenuhi batas kehilangan 24 jam; bila pemilik ingin lebih rendah, tambahkan arsip WAL (di luar cakupan P7).

Alat: `pg_dump` format custom dienkripsi dengan [age](https://age-encryption.org) memakai **kunci publik**. Kunci pribadi tidak ada di VPS aplikasi; simpan di pemilik dan satu salinan terpisah (pengelola kata sandi atau brankas fisik). Kehilangan kunci pribadi = backup tidak bisa dibuka.

```sh
age-keygen -o kunci-pribadi.txt          # di komputer pemilik; salin hanya baris "Public key: age1..." ke VPS
# di VPS, harian (cron/systemd timer, pengguna tanpa hak istimewa):
DATABASE_URL=postgres://... AGE_RECIPIENT=age1... \
  /srv/ngajigaes/app/scripts/ops-backup.sh /var/backups/ngajigaes
# lalu salin ke luar VPS, mis. rclone copy /var/backups/ngajigaes remote:ngajigaes-backup
```

`ops-backup.sh` menghasilkan tiga berkas per backup: `<db>-<stempel>.dump.age` (terenkripsi), `.sha256` dan `.snapshot.json` (sidik jari pembayaran, opt-out dan pesan keluar saat backup; tidak memuat nomor telepon, isi pesan atau nilai pelanggan). Simpan ketiganya bersama. Retensi usulan: 14 harian, 8 mingguan, 12 bulanan; hapus yang lebih tua secara otomatis di tujuan. Berkas `.dump.age` tidak boleh disimpan di repositori atau di folder yang dilayani web.

Jadwal dan unggah (dilatih 19 Des 2026, `deploy/scripts/backup-offsite.sh`, `jadwal-backup.sh`, `retensi-backup.mjs`): backup baru ditulis ke `/backup/pending`, diunggah ke tujuan (S3 kompatibel lewat rclone), diunduh ulang dan dicocokkan sha256, baru dipindah ke folder yang dibaca alarm umur backup. Putaran gagal tetap di `pending`, memicu alarm umur backup, dan diunggah pada putaran berikutnya (teruji dengan mematikan tujuan). Retensi 14 harian, 8 mingguan, 12 bulanan (minggu ISO UTC, yang terbaru selalu disimpan, batas hapus 50 berkas per putaran) dijalankan di tujuan. Berkas yang diunggah berawalan `age-encryption.org/v1`; kunci pribadi tidak ditemukan di kontainer mana pun. Tujuan di latihan adalah `rclone serve s3` lokal, **bukan penyedia nyata**: izin kunci akses khusus bucket, bandwidth, dan retensi sisi penyedia harus diuji di VPS. Kunci age dibuat pemilik di komputernya; VPS hanya memegang kunci publik (langkah ada di `deploy/README.md`, termasuk rotasi).

Rahasia di database (`secret_ref`) hanya berisi rujukan; nilai rahasia ada di `EnvironmentFile` atau brankas dan **tidak ikut backup database**. Backup `EnvironmentFile` terpisah, terenkripsi, dan jangan menyimpannya bersama dump.

## 5. Pemantauan worker dan sumber, alarm ke pemilik (teruji lokal; kanal luar terkunci)

`npm run ops:check` membaca langsung dari PostgreSQL (hanya baca) dan keluar dengan kode 2 bila ada alarm. Sejak Fase A2 hasilnya juga dievaluasi otomatis oleh worker (job `outbox:ops.alerts`, tiap 5 menit) dan dikirim lewat kanal alarm; CLI `npm run ops:alerts` menjalankan satu putaran manual (`OPS_ALERTS_DRY=1` hanya merencanakan).

**Alarm aktif.** Putaran alarm memakai hasil `ops:check` ditambah: detak proses (`ops_heartbeats`: worker utama, CRM, WooWa; basi > 3 mnt = worker macet), umur backup terbaru di `OPS_BACKUP_DIR` (usulan 26 jam; hanya diperiksa proses yang memasang volume backup, yaitu worker. Tombol evaluasi di Pengaturan meneruskan hasil worker terakhir), dan henti darurat WooWa. Satu masalah = satu kunci alarm: dikirim sekali, diulang paling cepat tiap jeda ulang (usulan 6 jam), dan tanda pulih dikirim ketika masalah hilang. Masalah yang hilang lalu muncul lagi dalam 15 menit (pantulan) ditekan. Riwayat dan alarm aktif tampil di Pengaturan, panel "Alarm ke pemilik" (pemilik saja).

**Kanal.** Antarmuka `AlertNotifier` dengan tiga adaptor: perekam (bawaan; satu-satunya yang aktif di demo/test, hanya mencatat riwayat), email dan Telegram. Email dan Telegram terkunci: tidak ada kode jaringan, hanya aktif bila `APP_MODE=live`, `ALERTS_ENABLED=true`, `CONNECTORS_ENABLED=true` dan kanal sudah dipilih pemilik lewat Pengaturan. Alamat penerima dan token hanya berupa `secret_ref` (`env:NAMA`), tidak pernah nilai mentah. **Keputusan pemilik (ralat B5.1, 23 Des 2026): tidak ada kanal alarm luar; pemilik memeriksa dashboard tiap hari lewat HP.** Kedua adaptor tetap terkunci.

**Pita alarm.** Bila ada alarm kritis terbuka, semua halaman menampilkan strip merah dengan tautan ke Pengaturan > Alarm (hanya peran yang boleh membaca pengaturan). Pita juga muncul bila pemeriksaan alarm berhenti lebih dari 3 kali jeda evaluasi (minimal 15 menit), tanda worker mati. Data diperbarui saat pindah halaman atau kembali ke aplikasi, tidak secara berkala, agar sesi tetap kedaluwarsa. **Alarm baru terlihat saat aplikasi dibuka**: tanpa membuka aplikasi tidak ada pemberitahuan ke HP.

**Pasang di HP (PWA).** Butuh HTTPS. Android (Chrome): menu titik tiga > "Instal aplikasi" atau "Tambahkan ke layar utama". iPhone (Safari): tombol Bagikan > "Tambah ke Layar Utama". Service worker hanya menyimpan halaman offline dan satu ikon; data dan respons API tidak disimpan di HP.

| Area | Yang diperiksa | Alarm bila (bawaan, dapat diubah lewat `OPS_*`) |
|---|---|---|
| Umum | `schema_migrations` terhadap `db/migrations` | ada migrasi tertunda; peringatan bila berkas tidak terbaca |
| Scalev | `jobs` inbox/outbox/reconcile, `event_inbox` scalev, koneksi | pekerjaan siap tertua > 10 mnt, `running` macet > 15 mnt (antrean `reconcile`: keduanya 6 jam), ada `dead`, event belum diterapkan > 5 mnt atau `failed`; koneksi live tanpa keberhasilan > 26 jam; rekonsiliasi harian gagal atau menemukan selisih (bagian 15) |
| Meta | `ad_accounts`, `sync_runs`, koneksi | laporan lengkap terakhir > 60 mnt (PRD 18), `access_error`, percobaan `failed`; peringatan bila parsial |
| CRM | `flow_tokens` | timer lewat jatuh tempo > 10 mnt, token `failed`; peringatan bila ada `held` |
| WooWa | `messages` `sending`/`unknown`/`queued`, `woowa_sender` | `sending` atau `unknown` > 30 mnt; peringatan bila henti darurat aktif atau ada `unknown` |

Alarm bukan kata akhir: simulasi (`mode simulation`) ditampilkan sebagai tanda "bukan sumber nyata" supaya status hijau tidak dibaca sebagai sumber nyata sehat. **Celah yang tersisa:** tidak ada pemberitahuan ke luar aplikasi (keputusan pemilik). Bila server mati total, aplikasi tidak bisa dibuka sama sekali: pasang pemantau luar terhadap `GET /api/v1/health`. PWA belum dicoba di HP fisik.

**Status migrasi.** Bila kode lebih baru dari database, aplikasi tetap jalan lewat jalur mentah yang lambat (staging pernah berhari-hari di 0960). Cara melihatnya:

| Tempat | Isi |
|---|---|
| `GET /api/v1/health` (tanpa login) | `{"status":"degraded","migrations":{"pending":N,"latest_applied":"0960","latest_available":"1091"}}`; `ok` bila `pending` 0. HTTP 503 dengan `migrations: null` bila database atau daftar migrasi tidak terbaca. Demo: `ok`, `migrations: null` |
| Healthcheck kontainer web (`deploy/Dockerfile`) | memanggil rute ini: `degraded` karena migrasi tertunda tetap sehat (terlihat lewat alarm), 503 = tidak sehat |
| Log saat start (web, worker, worker CRM, worker WooWa) | satu baris `PERINGATAN: N migrasi database tertunda` |
| Alarm `umum:db.migrations_pending` (kritis) | di Pengaturan "Alarm ke pemilik" dan `ops:check`; ikut jeda ulang, pulih dan penerima alarm lain. Butuh worker utama jalan |
| `npm run db:migrate -- --status` | daftar per berkas, `[ ]` = belum diterapkan |

`pending` membandingkan berkas di dalam rilis yang sedang jalan dengan `schema_migrations`. HTTP 200 tetap dikirim saat `degraded` karena tertunda, jadi pemantau luar harus membaca `status`, bukan kode HTTP.

Tindakan per alarm:
- **Antrean macet atau `dead`**: lihat `select queue, kind, attempts, last_error from jobs where state in ('dead','failed') order by finished_at desc limit 20` (galat sudah bebas PII). Perbaiki penyebab, lalu kembalikan ke antrean: `update jobs set state='queued', attempts=0, run_at=now() where id = ...`.
- **Inbox gagal atau karantina**: webhook cacat tersimpan sebagai karantina dengan `payload_sha256`; periksa `signature_valid`. Jangan memproses ulang manual tanpa memeriksa tanda tangan.
- **Meta terlambat atau `access_error`**: omzet dan CRM tetap berjalan; saran iklan ditahan otomatis. Periksa token (Hermes), lalu jalankan sinkron ulang. Jangan mencabut token hanya untuk menguji.
- **Pesan `sending` atau `unknown` macet**: jangan kirim ulang. Gunakan "Periksa status" di detail broadcast; kirim ulang hanya bila penyedia memastikan pesan tidak ada.
- **Henti darurat**: dari UI Broadcast (pemilik/CS) atau `woowa_sender.halted`. Membuka kembali hanya oleh pemilik dengan tiga konfirmasi dan tanpa pesan `sending`/`unknown`.
- **Migrasi tertunda**: cadangkan dulu (`ops-backup.sh`, bagian 4), lalu `npm run db:migrate` (Compose: `docker compose ... run --rm migrate`), mulai ulang web dan worker, cek `GET /api/v1/health` = `ok`.

## 6. Pemulihan dari backup (teruji lokal, `npm run ops:drill`)

Restore **selalu ke database baru**, tidak pernah menimpa database yang ada. Setelah restore, pengiriman WooWa ditutup otomatis dan hanya dibuka manual setelah verifikasi.

```sh
# 1. Hentikan web dan worker (systemctl stop ngajigaes-*). Tutup pengiriman bila instance lama masih hidup.
# 2. Ambil backup terbaru dari penyimpanan di luar VPS. Kunci pribadi dari pemilik (jangan disimpan di VPS lama).
# 3. Restore + migrasi + tutup pengiriman + verifikasi
TARGET_URL=postgres://.../ngajigaes_baru AGE_IDENTITY_FILE=/aman/kunci-pribadi.txt \
  /srv/ngajigaes/app/scripts/ops-restore.sh /var/backups/ngajigaes/ngajigaes-20261218T020000Z
# 4. Bila VERIFIKASI LULUS: arahkan DATABASE_URL tiap peran ke database baru, mulai web dan worker.
# 5. Rekonsiliasi sumber untuk celah waktu (event yang masuk setelah backup): jalankan rekonsiliasi Scalev dan sinkron Meta 7 hari.
# 6. Buka kembali pengiriman HANYA setelah daftar verifikasi di bawah selesai dan pemilik menyetujui.
```

`TARGET_URL` memakai superuser (membuat database dan memindahkan kepemilikan). `ops-restore.sh` memeriksa checksum, mendekripsi, membuat database, `pg_restore --exit-on-error`, menerapkan migrasi yang belum ada, memasang lagi pemilik dan grant (`db:roles`; `pg_restore --no-owner --no-privileges` membuangnya, sandi peran tidak diubah), menutup pengiriman (`woowa_sender.halted=true` untuk semua toko) lalu menjalankan `npm run ops:verify -- <snapshot>`. Verifikasi membandingkan dengan snapshot saat backup dan memeriksa aturan:

| Yang diverifikasi | Cara | Gagal bila |
|---|---|---|
| Pembayaran | jumlah order lunas, omzet, jumlah dan nilai pembayaran lunas, refund terkonfirmasi | berbeda dari snapshot, atau ada order berstatus bayar tanpa `paid_at` |
| Opt-out | identitas dengan izin pemasaran terakhir `revoked` (sidik jari ID) dan tujuan diblokir | berbeda dari snapshot, atau ada pesan promosi antre untuk kontak opt-out |
| Pesan terkirim | pesan per status, sidik jari ID pesan keluar (`accepted` dan sesudahnya, `unknown`), jumlah bukti `message_events` | berbeda dari snapshot, atau ada pesan `sending` |
| Pengiriman | `woowa_sender.halted` | belum tertutup |

Latihan dari penyimpanan di luar VPS (19 Des 2026, `deploy/scripts/restore-offsite.sh`): unduh, cek sha256, dekripsi, restore ke database kosong, migrasi, tutup pengiriman, verifikasi pembayaran, opt-out dan pesan terkirim. DB 100.000 order (24 MB terenkripsi): backup, unggah dan verifikasi tujuan 4 dtk, total pemulihan 5 dtk, `VERIFIKASI LULUS`; unduh tercatat 0 dtk karena tujuan ada di mesin yang sama. Kunci salah dan berkas tujuan rusak 1 byte ditolak (kode keluar 1; database tujuan tidak dibuat pada berkas rusak). Kunci pribadi untuk restore di kontainer non-root harus berupa berkas sementara mode 0400 milik uid 1000, dipasang read-only lalu dihapus (percobaan pertama gagal karena izin berkas; lihat `deploy/README.md` bagian 7). **Wajib diulang di VPS nyata**: waktu unduh dari penyedia, restore pada ukuran data nyata, dan RTO sebenarnya.

Verifikasi lulus tidak otomatis berarti aman dibuka. Setelah celah waktu antara backup dan insiden, tiga hal harus dikerjakan manusia: (a) rekonsiliasi pembayaran dengan Scalev untuk periode celah, (b) periksa `STOP` atau opt-out yang masuk setelah backup (pelanggan yang membalas STOP setelah backup tidak ada di data pulih; WooWa harus diperiksa untuk balasan masuk periode itu, atau kirim hanya ke yang izinnya terbukti), (c) pesan yang sempat keluar setelah backup tidak ada di data pulih, jadi cek riwayat di penyedia sebelum mengirim ulang agar tidak terjadi pesan ganda. Selama (b) dan (c) belum jelas, biarkan pengiriman tertutup.

Hasil latihan lokal (16–18 Des 2026, satu mesin, tanpa jaringan): DB uji 28 migrasi, pemulihan dan verifikasi di bawah 1 detik; DB beban 100.000 order (24 MB terenkripsi) backup 2 detik, restore dan verifikasi 3 detik. Kegagalan yang terdeteksi: kunci pribadi salah, berkas rusak (checksum), prefiks tidak ada, pembayaran atau blokir opt-out yang hilang setelah backup. Log: `eksekusi/bukti-ops/`. Angka waktu ini bukan RTO produksi; ukur ulang di VPS dengan ukuran data nyata dan unduhan dari penyimpanan di luar VPS.

## 7. Latihan bulanan

1. Ambil backup terbaru dari penyimpanan di luar VPS (bukan dari VPS).
2. Restore ke database staging dengan `ops-restore.sh` dan catat durasi.
3. Pastikan `VERIFIKASI LULUS`, jalankan `npm run ops:check`, buka aplikasi staging dan cocokkan angka Ringkasan dengan snapshot.
4. Catat tanggal, durasi, hasil dan nama pelaksana di STATUS.md. Latihan yang gagal = insiden prioritas tinggi.

## 8. Rilis dan rollback

**Urutan rilis** (staging dulu, lalu produksi dengan langkah sama):
1. `ops-backup.sh` database tujuan (cadangan tepat sebelum rilis).
2. Unduh kode ke folder rilis baru (`/srv/ngajigaes/releases/<tanggal>`), `npm ci && npm run build`.
3. `npm run db:migrate` terhadap database tujuan (`MIGRATE_DATABASE_URL`; Compose menjalankan `roles` lalu `migrate` sendiri saat `up`). Migrasi berurutan, tiap berkas dalam satu transaksi (gagal = batal total), terkunci dengan advisory lock, dan berkas yang sudah diterapkan tidak boleh diubah (checksum). Migrasi hanya maju; tidak ada skrip turun.
4. Ganti tautan `current` ke rilis baru; mulai ulang web lalu worker.
5. Periksa `ops:check`, login, Ringkasan, dan SSE (bagian 3).

**Rollback kode** (tanpa perubahan skema yang merusak): kembalikan tautan `current` ke rilis sebelumnya dan mulai ulang web dan worker. Rilis sebelumnya tetap berjalan terhadap skema baru bila migrasi hanya menambah (tabel, kolom opsional, indeks), yang menjadi aturan migrasi P7 (0800 menambah dua tabel).

Rilis yang lebih lama dari migrasi terpasang: `db:migrate` versi lama menolak ("sudah diterapkan tetapi berkasnya tidak ada"), jadi naikkan tanpa migrasi (`$DC up -d --no-deps app worker worker-crm worker-woowa`).

**Rollback data**: bila migrasi atau rilis merusak data, jangan memperbaiki langsung di produksi. Pulihkan backup yang diambil pada langkah 1 ke database baru (bagian 6), jalankan rilis lama terhadapnya, lalu rekonsiliasi celah waktu. Perubahan skema yang menghapus atau mengubah kolom wajib memakai pola dua rilis (tambah dulu, hapus rilis berikutnya).

**Mematikan fitur tanpa rilis**: `WOOWA_SEND_ENABLED=false`, `META_SYNC_ENABLED=false`, `CONNECTORS_ENABLED=false` lalu mulai ulang proses; henti darurat WooWa tersedia di UI tanpa mulai ulang.

## 9. Rotasi rahasia dan insiden

- **Token Meta**: terbitkan baru, perbarui rujukan rahasia di server, mulai ulang worker, jalankan sinkron ulang. Token lama dicabut setelah sinkron sukses. Token tidak pernah masuk Git, log, ekspor atau browser (H10 menunggu Hermes).
- **Rahasia webhook Scalev**: ganti di Scalev dan di rujukan rahasia secara berurutan; event dengan tanda tangan salah masuk karantina, bukan diterapkan.
- Mode live menolak `SESSION_SECRET`, `MFA_ENCRYPTION_KEY` dan `IDENTITY_KEY` yang lemah saat startup (karakter berulang, entropi rendah, kata contoh). Buat dengan `openssl rand -base64 48` (sesi dan identitas) dan `openssl rand -base64 32` (MFA).
- **`SESSION_SECRET`**: mengganti memutus semua sesi. **`MFA_ENCRYPTION_KEY`**: mengganti membuat semua pengguna mendaftar ulang MFA. **`IDENTITY_KEY`**: mengganti mengubah HMAC nomor; jangan diganti tanpa migrasi ulang hash.
- **Reset MFA darurat** (HP authenticator hilang dan kode pemulihan habis): hanya dari shell server, tidak ada rute API. `npm run ops:mfa-reset -- --email <login>` (Compose: `$DC run --rm --no-deps worker npm run ops:mfa-reset -- --email <login>`). Minta ketik ulang login, menghapus pendaftaran MFA dan mencabut semua sesi pengguna itu, mencatat audit `mfa.emergency_reset`; ditolak di `APP_MODE=demo`. **Segera masuk dan daftarkan authenticator baru**: sampai itu, sandi saja cukup untuk masuk dan mendaftarkan MFA. Bila sandi mungkin bocor, ganti dulu (`npm run aktivasi:atur-sandi`).
- **Perangkat tepercaya** (R-63): kotak "Ingat perangkat ini selama 30 hari" (bawaan tercentang) muncul bersama kolom kode saat masuk. Login berikutnya dari browser itu cukup sandi; aksi sensitif tetap meminta kode di `/masuk/mfa`. Perangkat hilang: pemilik akun membuka `/masuk/mfa` lalu **Cabut** atau **Cabut semua**, kemudian **ganti sandi** di `/masuk/sandi` (ini yang memutus sesi yang masih berjalan). Ganti sandi, `aktivasi:atur-sandi`, `ops:mfa-reset` dan menonaktifkan pengguna mencabut semua perangkat otomatis. Audit: `mfa.trusted_device_added`, `mfa.skipped_trusted_device`, `mfa.trusted_device_revoked`. Di komputer bersama, hilangkan centangnya.
- **Kode pemulihan MFA**: simpan di luar HP authenticator (pengelola kata sandi di komputer, atau kertas di tempat terkunci). HP hilang tanpa kode itu berarti harus lewat shell server.
- **Dugaan kebocoran data atau pesan ganda/setelah opt-out**: tutup pengiriman, hentikan worker WooWa, simpan log, catat di `audit_log`, hubungi pemilik. PRD 19: kejadian itu menghentikan alur terkait dan memicu investigasi.

### Sandi sementara (dijalankan Hermes)

Pemilik tidak memakai SSH, dan sandi pilihan pemilik tidak boleh lewat chat. Untuk login pertama atau lupa sandi, Hermes menerbitkan sandi sementara. Perlu migrasi `1140` sudah terpasang.

1. Hermes menjalankan (tanpa terminal interaktif):
   `npm run aktivasi:atur-sandi -- --login <login> --sementara`
   Compose: `$DC run --rm --no-deps -T worker npm run aktivasi:atur-sandi -- --login <login> --sementara`
2. Sandi tercetak sekali di keluaran perintah. Hermes mengirimnya ke pemilik **satu kali** lewat chat, tanpa menyalinnya ke laporan, berkas, log atau Git.
3. Pemilik **segera** masuk (berlaku 24 jam, hanya satu kali masuk), lalu mengganti sandi di layar yang muncul (minimal 12 karakter). Sebelum diganti, semua halaman dan API lain tertutup.
4. **Pemilik wajib MFA.** Sesudah ganti sandi ia diarahkan mendaftar authenticator, dan dashboard serta API tertutup sampai kodenya benar. Simpan kode cadangan. Akun yang sudah punya MFA diminta kode saat masuk dan sekali lagi saat ganti sandi (kode berikutnya, bukan kode yang sama). Peran lain tidak berubah.

Bila layar berkata:
- "sudah pernah dipakai": bila pemilik sendiri (tab tertutup atau sesi menganggur 3 jam), jalankan ulang langkah 1. Bila **bukan** pemilik, anggap bocor: jalankan ulang langkah 1, lalu periksa audit `auth.login`, `auth.password_changed` dan `mfa.enroll_confirm` untuk akun itu.
- "kedaluwarsa": jalankan ulang langkah 1.
- "Login atau sandi salah" padahal sandi baru diterbitkan: bila orang lain sudah mengganti sandinya, langkah 1 mengambil alih lagi.
- Diminta kode authenticator yang tidak dipunyai pemilik (orang lain mendaftarkannya, atau HP hilang dan kode cadangan habis): langkah 1 ditambah `--reset-mfa` di belakang `--sementara`. Menghapus authenticator lama dan mencabut semua sesi; pemilik mendaftar ulang segera sesudah ganti sandi. Jalankan hanya atas permintaan pemilik sendiri.
- "Terlalu banyak percobaan": tunggu (paling lama 15 menit).

Menjalankan `--sementara` mencabut semua sesi pengguna itu dan mencatat audit `auth.temp_password_issued` tanpa sandi. Ditolak di `APP_MODE=demo`. Ganti sandi biasa: menu profil atau Pengaturan > Akun > Ganti sandi.

## 10. Yang belum ada atau belum diuji

- Belum ada VPS, domain, sertifikat nyata atau penyimpanan penyedia nyata. Paket pasang (`deploy/`: Dockerfile, compose, nginx, Caddy, systemd, skrip backup/restore) sudah dilatih secara lokal di Docker (19 Des 2026, bukti di [bukti-ops/fase1-latihan](bukti-ops/fase1-latihan/README.md)): proksi dengan TLS self-signed, jadwal backup ke penyimpanan tiruan di luar VPS, restore darinya, uji beban 100.000 order dalam kontainer (p95 ringkasan 10 pengguna 2276 ms, nol galat; CPU database hampir 4 vCPU).
- Harus diulang di VPS nyata: Let's Encrypt/ACME dan pembaruannya, penyimpanan penyedia (izin, bandwidth, waktu unduh), RTO sebenarnya, UFW dan perilaku iptables Docker, port diperiksa dari internet, kapasitas dan p95 di VPS, batas CPU/RAM kontainer. Unit systemd (`deploy/systemd/`) hanya lolos `systemd-analyze verify`, belum dijalankan.
- Tidak ada kanal alarm luar (ralat B5.1): alarm hanya terlihat di aplikasi lewat pita dan Pengaturan > Alarm (bagian 5). Adaptor email dan Telegram tetap terkunci. Pemasangan PWA baru diperiksa di Chromium, belum di HP fisik.
- Tidak ada uji kapasitas VPS. Uji beban lokal ada di [bukti-perf](bukti-perf/README.md) dan bukan janji kapasitas.
- Masa simpan data pribadi (PRD 18) **belum diputuskan pemilik (B4)**. Kode sudah ada dan teruji lokal: pembersih harian 03.00 WIB (job `outbox:ops.retention`, `live-retention` ikut terdaftar), dry-run di Pengaturan, dan alur koreksi/hapus data pelanggan oleh pemilik (MFA segar, alasan wajib). Nilai usulan berlabel "menunggu keputusan pemilik" (lihat bagian 11). Belum ada: pengujian kebijakan hukum (UU PDP) oleh pihak berwenang, penghapusan data di backup lama (backup tetap memuat data sebelum dihapus sampai ikut kedaluwarsa) dan hapus massal lintas toko.
- Arsip WAL/PITR tidak disiapkan; kehilangan data maksimum adalah interval backup.

## 11. Retensi data pribadi dan permintaan hapus data (Fase A3, teruji lokal)

Semua angka di bawah adalah **usulan agen, menunggu keputusan pemilik (B4)**. Pemilik mengubahnya di Pengaturan, panel "Retensi data pribadi" (izin `privacy.manage`, MFA segar); server menolak nilai di bawah batas bawah. Tanpa keputusan, usulan berlaku.

| Jenis | Tindakan | Usulan | Batas bawah |
|---|---|---|---|
| Event webhook mentah (`event_inbox.payload`, event selesai) | samarkan payload, baris dan hash tetap | 30 hari | 7 |
| Baris inbox selesai (tidak dirujuk run alur atau outbox) | hapus | 365 hari | 90 |
| Payload live/SSE (`change_outbox`) | hapus | 7 hari | 3 |
| Riwayat pesan selesai + bukti + percobaan (bukan yang berisi STOP) | hapus | 365 hari | 30 |
| Nomor telepon kontak tanpa order, pesan atau izin baru | kosongkan nilai, hash tetap | 730 hari | 180 |
| Log audit (kecuali entitas `privacy` dan `retention`) | hapus | 730 hari | 365 |
| Berkas ekspor di `EXPORT_DIR` (saat ini ekspor dialirkan, tidak disimpan) | hapus | 7 hari | 1 |
| Riwayat pekerjaan antrean (`done`/`dead`) | hapus | 30 hari | 7 |
| Riwayat alarm dan alarm pulih | hapus | 180 hari | 30 |

Tidak pernah dihapus oleh retensi: `consent_log` (bukti izin dan cabut), `message_blocks` (nomor opt-out/STOP, kunci HMAC `IDENTITY_KEY`), order dan angka keuangan. Peringatan: menghapus riwayat pesan juga menghapus kunci dedup (`messages.dedup_key`) pesan itu, jadi pemicu yang sama yang terjadi lagi sesudah masa simpan dapat mengirim pesan yang sama untuk kedua kalinya.

**Menjalankan.** Worker mengantre job harian `ops.retention` pukul 20.00 UTC (03.00 WIB), satu per hari walau banyak proses. Idempoten: menjalankan ulang tidak mengubah hasil kedua. Satu putaran pada satu waktu (kunci advisory `ngajigaes:retention`). Dry-run: tombol "Pratinjau" di Pengaturan atau `POST /api/v1/privacy/retention/run {"dry_run": true}`; hanya menghitung dengan WHERE yang sama. Setiap jenis yang menghapus tercatat di `audit_log` (`retention.purge`), detak `retention` dicatat. DELETE pada `audit_log`, `message_events` dan `message_attempts` hanya bisa lewat fungsi SECURITY DEFINER milik peran `ng_purge_owner` (migrasi 0960; bendera `ng.retention_purge` dari 0921 sudah tidak berlaku). Migrasi 1160 menjadikan `ngajigaes_worker` anggota `ng_purge_runner`; web (`ngajigaes_app`) bukan anggota, jadi retensi nyata yang diminta lewat API diantre ke worker (balasan 202, audit `retention.requested`). Hapus data pelanggan tetap langsung dari web lewat dua fungsi penyamaran. Tidak satu pun peran aplikasi superuser atau anggota `ng_purge_owner`. UPDATE dan DELETE di luar fungsi itu tetap ditolak. Rincian di [KEAMANAN.md](KEAMANAN.md).

**Koreksi dan hapus data pelanggan.** Dari detail kontak (pemilik saja): alasan wajib (minimal 10 karakter, tanpa data pribadi), MFA segar. Hapus mengosongkan nama, nilai nomor/email, catatan tugas, alasan kalah dan alasan pindah tahap (migrasi 0922), konteks pesan, referensi bayar dan payload event mentah yang memuat ID pelanggan; mencabut izin pemasaran dan membatalkan alur dan pesan antre. Yang tetap: baris order dan semua angka keuangan, riwayat izin, dan blokir nomor opt-out lewat hash. Mengulang permintaan tidak mengubah apa pun. Tercatat di `data_subject_requests` dan `audit_log` (entitas `privacy`) tanpa nilai data pribadi. **Backup lama tetap memuat data sebelum dihapus** sampai backup itu kedaluwarsa; pemulihan dari backup harus mengulang permintaan hapus (daftar di `data_subject_requests`).

## 12. Aktivasi WooWa (belum pernah dijalankan; adaptor baru teruji terhadap server tiruan)

Otomasi WhatsApp tidak resmi: nomor bisa diblokir. Pakai nomor khusus otomasi bila ada. Kontrak dan batas: [catatan/woowa-kontrak-api.md](catatan/woowa-kontrak-api.md).

Prasyarat: subdomain dengan TLS, persetujuan eksplisit pemilik, daftar nomor internal berizin, `IDENTITY_KEY` terisi.

1. **Jaringan (Hermes).** Izinkan keluar HTTPS dari VPS ke `notifapi.com`. Di compose, `backend` itu `internal: true`: tambahkan `-f docker-compose.egress.yml` agar `worker` DAN `worker-woowa` (keduanya menjalankan pekerjaan WooWa) mendapat jaringan `egress`. Ini juga membuka jalur keluar untuk konektor lain di `worker`. Daftar host dan firewall keluar opsional: `deploy/README.md` "Jalur keluar worker". Menyalakan flag tetap butuh izin pemilik.
2. **Env di server (Hermes), bukan Git:** `WOOWA_API_KEY` (menu My WhatsApp, Get Key), `WOOWA_WEBHOOK_TOKEN` (`openssl rand -hex 32`), `WOOWA_WEBHOOK_STORE` (kode toko pemilik nomor itu, `select code from stores`), `WOOWA_WEBHOOK_TOKEN_PREVIOUS` (kosong kecuali rotasi). Compose meneruskannya lewat `env_file` ke web dan worker; unit systemd harus memuatnya sendiri.
3. **Log proksi (Hermes).** Token ada di path URL. Pakai templat di `deploy/nginx/` (`staging.conf.template` atau `host-staging.conf.example`): sudah memuat `location /api/webhooks/woowa/` dengan `access_log off`, `error_log ... crit` dan `limit_req`. Server yang konfigurasinya disalin sebelum perubahan itu harus diperbarui. `deploy/caddy/Caddyfile` dan `Caddyfile.berkas` juga sudah menyamarkan URI di log galat. Sesudah uji pertama, `grep -c <token> /var/log/nginx/*.log` harus 0.
4. Migrasi (`npm run db:migrate`, termasuk 1030), mulai ulang web dan worker. Flag kirim masih `false`.
5. **Pasang webhook** di WooWa: `POST https://notifapi.com/webhook` dengan header `x-output: standard_json` dan body `{"key":"<kunci>","action":"set","url":"https://<subdomain>/api/webhooks/woowa/<token>"}`. Jalankan dari server, jangan tempel kunci di chat atau riwayat bersama.
6. **Uji masuk.** Kirim pesan dari satu nomor internal yang ada sebagai kontak di toko `WOOWA_WEBHOOK_STORE`: harus muncul tugas "Balas pelanggan". Kirim `STOP`: nomor terblokir. Simpan contoh payload tersamar dan jalankan `npm run woowa:cek-kontrak`.
7. **Uji keluar, satu nomor internal dulu.** Hanya bisa di `APP_MODE=live`; staging (`APP_MODE=test`) hanya bisa menguji webhook masuk. Set `CONNECTORS_ENABLED=true` dan `WOOWA_SEND_ENABLED=true`, mulai ulang. Buat broadcast mode **Uji internal** dengan daftar nomor internal saja. Perhatikan: `CONNECTORS_ENABLED` juga membuka konektor lain yang sudah dikonfigurasi (Scalev, Meta).
8. Pemutus. **Henti darurat otomatis** (kunci/akun ditolak 3 kali atau perangkat terputus): alasan tampil di layar pesan; betulkan, lalu pemilik menjalankan pemulihan. Log `pemutus terbuka`: jeda 15 menit yang pulih sendiri, periksa batas kirim atau bentuk respons.
   Periksa status pesan: `Diterima penyedia` berarti `msg_id` dikenali. `Belum diketahui` berarti bentuk respons belum cocok: matikan `WOOWA_SEND_ENABLED`, jangan kirim ulang, sesuaikan `parse.ts`.
9. **Alur otomatis (bawaan mati).** Pesan alur, after-sales, Peta Produk dan pascabeli tetap `Pesan simulasi` sampai pemilik menyalakannya per alur:
   1. Pengaturan, "Aturan kirim WhatsApp": isi **Nomor uji internal** dengan nomor milik tim yang sudah setuju. Nomor yang tercatat sebagai kontak pelanggan ditolak. Jam akhir pesan layanan, batas 1/24 jam dan batas pengingat bawaannya sama dengan aturan lama; ubah hanya bila perlu. Pesan yang sudah ditahan memakai jadwal lamanya (perubahan berlaku pada penahanan berikutnya).
   2. "Kirim nyata per alur": isi nomor uji, klik **Uji internal** pada satu alur, pastikan pesan `[UJI]` diterima. Uji hanya memakai template pertama alur itu.
   3. Klik **Nyalakan** lalu konfirmasi. Hanya pesan yang dibuat sesudahnya yang nyata; antrean lama tetap simulasi.
   4. Pantau 24 jam, baru alur berikutnya. **Matikan** mengembalikan antrean alur itu ke simulasi.
   Saklar tetap menyala saat versi pipeline atau tema diganti: matikan dulu bila isi pesan versi baru belum diuji. Pesan bertautan (bayar, checkout, penawaran) masih diblokir `LINK_INVALID` sampai tautan Scalev terpasang.
10. **Pesan belum pasti.** Broadcast, panel "Pesan belum pasti": cek WhatsApp pengirim, pilih terkirim (tulis buktinya) atau tidak terkirim. Saat memulihkan henti darurat, opsi "ditandai tidak pasti" membuka pengiriman tanpa memutuskan satu per satu; pesan itu tidak pernah dikirim ulang dan broadcast-nya tetap berstatus berjalan.

**Rotasi token webhook:** token lama pindah ke `WOOWA_WEBHOOK_TOKEN_PREVIOUS`, isi token baru, mulai ulang web, set ulang URL (langkah 5), uji, kosongkan `*_PREVIOUS`, mulai ulang.

**Mematikan:** `WOOWA_SEND_ENABLED=false` lalu mulai ulang, atau henti darurat di UI. Webhook masuk (STOP) tetap diproses; untuk menutupnya kosongkan token. **Kunci bocor:** buat ulang di dashboard WooWa, ganti `WOOWA_API_KEY`.

**Fase 4a, baca saja (25 Des 2026).** Untuk produksi tahap 1 pakai [deploy/README-produksi.md](../deploy/README-produksi.md) "Fase 4a WooWa baca saja", bukan langkah di atas: token dan kode toko saja, tanpa `WOOWA_API_KEY`, tanpa jalan keluar ke `notifapi.com`, webhook dipasang pemilik lewat dashboard. Status di Pengaturan: "Baca saja (tidak mengirim)". Ringkasan bentuk payload: `npm run woowa:bentuk`.

## 13. Katalog produk dari Scalev (teruji lokal dengan data sintetis; belum dengan akun nyata)

Daftar produk mengikuti katalog Scalev. Satu varian Scalev = satu produk internal; varian yang sama di toko lain memakai produk yang sama.

**Cara menjalankan**

| Cara | Perintah atau tempat | Catatan |
|---|---|---|
| Tombol | Produk & tes, "Sinkron dari Scalev" | izin `settings.write` (pemilik, MFA segar), kelas batas impor 10/jam |
| Harian | worker utama, job `reconcile:catalog.sync` 03.00 WIB | hanya bila `CONNECTORS_ENABLED=true` |
| Server | `npm run katalog:scalev [-- --toko <kode>] [--terapkan]` | tanpa `--terapkan` hanya menghitung |
| Baca nyata (staging) | `npm run katalog:scalev -- --sumber=scalev [--toko <kode>]` | semua `APP_MODE`, tidak menulis; butuh `SCALEV_API_KEY` (opsional `SCALEV_STORE_ID`) |
| Cek akses | `npm run katalog:scalev -- --bentuk` | tanpa database; butuh `APP_MODE=live`, `CONNECTORS_ENABLED=true`, `SCALEV_API_KEY` (opsional `SCALEV_STORE_ID`) |

**Syarat live:** koneksi Scalev toko bermode `live` dengan `secret_ref` (token baca: scope `product:list`, `product:read`), dan ID toko Scalev (`capabilities.store_id`, atau `id_scalev` toko di YAML keputusan).

**ID toko dan galat API.** ID toko harus angka atau diawali `store_` (pola `store_id` OpenAPI `GET /v3/products`; boleh beberapa, dipisah koma). Nilai lain ditolak sebelum memanggil API, dengan pesan yang menyebut sumbernya (`SCALEV_STORE_ID`, `connections.capabilities.store_id` atau `stores.external_id` toko), tanpa mencetak nilainya. Balasan 4xx ditampilkan sebagai `API baca Scalev membalas <kode>. <kunci galat/pesan>` (maks 200 karakter, teks dikutip, email, angka panjang dan token disamarkan; badan bukan JSON hanya panjangnya).

**Di mode test/staging** (`APP_MODE=test`) tombol dan `--terapkan` ditolak ("Penerapan katalog hanya di APP_MODE=live. ..."), jadi produk contoh tidak tercampur dengan data Scalev nyata di database staging. Dry-run tanpa flag menghitung katalog sintetis dan berlabel "SINTETIS, bukan data Scalev". `--sumber=scalev` membaca katalog Scalev nyata lalu menampilkan rencana terhadap database (tambah, ubah, hilang) dan berapa ID varian pada order yang ada di katalog. `NG_KATALOG_FIXTURE=1` hanya untuk tes; jangan dipasang di server.

**Yang diubah sinkron**

- Produk baru: SKU `SCV-<id varian>`, `readiness=draft`, `sales_status=inactive`. Order lama dengan varian itu dan belum berproduk ikut terhubung.
- Nama dan harga mengikuti Scalev. Varian tanpa harga: harga lokal tetap.
- HPP, checklist, atribut, PIC dan status jual tidak disentuh.
- Varian yang hilang ditandai "Hilang di Scalev" dan tidak ditawarkan di Peta Produk. Tidak ada yang dihapus. Pemetaan manual yang tidak ada di Scalev hanya dihitung "tidak cocok".
- Katalog kosong, respons tak dikenal atau galat jaringan: tidak ada yang diubah; `sync_runs` mencatat `failed`.

**Dengan impor keputusan (B3.1):** impor mencocokkan lewat ID varian, lalu mengganti SKU `SCV-…` dengan SKU dari YAML, mengaktifkan produk dan memasukkan HPP. Untuk produk hasil Scalev, nama dan harga YAML diabaikan (dicatat di keluaran impor). Urutan sinkron dulu atau impor dulu sama-sama aman.

## 14. Definisi metrik: gross profit, ROAS, fee (keputusan MZ 23 Des 2026)

| Metrik | Rumus | Catatan |
|---|---|---|
| Omzet lunas | nilai barang setelah diskon (`goods_net`), menurut tanggal bayar pertama (WIB) | ongkir, pajak titipan dan biaya pembayaran yang ditanggung pembeli tidak dihitung; refund tidak mengurangi |
| Belanja iklan | belanja Meta aktual, termasuk iklan tanpa order | dari sinkron Meta |
| Gross profit | omzet lunas − belanja iklan | refund, HPP, fee, gaji dan beban lain tidak ikut |
| ROAS | omzet lunas ÷ belanja iklan | belanja nol atau belum diketahui tampil "–" |
| Gross profit setelah fee | gross profit − (`payment_fee` + `scalev_fee` + biaya transaksi/payment gateway yang dicatat) | hanya di Keuangan dan ekspornya |

"Laba kotor" (penjualan bersih − HPP) dan "Laba operasional" tetap ada di Keuangan dan artinya tidak berubah. Fee masuk biaya variabel, jadi laba operasional ikut berkurang.

**Status data.** Sinkron Meta tertunda: gross profit dan ROAS memakai nilai terakhir dan berlabel Sementara. Meta belum pernah tersinkron: kosong ("Belum tersedia"), bukan Rp0. Sebagian hari tanpa data belanja: gross profit hari itu lebih besar dari sebenarnya dan berlabel Sementara.

**Fee Scalev.** Dibaca dari `payment_fee` dan `scalev_fee` pada payload webhook atau detail order, dibulatkan ke rupiah. Kosong berarti tertunda, bukan nol; rekonsiliasi harian memeriksa ulang order lunas yang feenya masih kosong, juga yang di luar jendela (200 terbaru per malam, bagian 15). Sisanya perlu tarik ulang. Jangan catat fee yang sama lagi di tab Biaya (terhitung dua kali). Refund tidak mengembalikan fee. `net_payment_revenue` belum dipakai.

**Target.** Dasar "Gross profit" dipilih di halaman Target (atau `B1.3: gross_profit` pada berkas keputusan). Realisasinya hanya terlihat peran dengan `finance.read`.

### Pengukuran 3 lapis (tanpa UTM)

| Lapis | Layar | Angka | Sifat |
|---|---|---|---|
| 1. Uang nyata | Ringkasan | omzet lunas, belanja Meta, ROAS total (omzet ÷ belanja), gross profit | order lunas Scalev |
| 2. Menurut Meta | Performa iklan | nilai pembelian, pembelian, ROAS Meta (nilai ÷ belanja), CPA Meta (belanja ÷ pembelian), estimasi profit Meta (nilai − belanja) | klaim atribusi Meta, bukan uang masuk |
| 3. Di luar iklan | Di luar iklan | per hari WIB: omzet lunas − nilai pembelian menurut Meta | sisa omzet organik dan lainnya |

Cara membaca lapis 3:
- Sisa negatif berarti Meta mengklaim lebih dari uang masuk. Angkanya tidak dipotong ke nol.
- Hari dengan data Meta tertunda tampil "Tertunda" tanpa angka. Total hanya menjumlah hari lengkap dan menyebut jumlah harinya.
- Sisa bukan angka organik murni. Di dalamnya ada WhatsApp, penjualan berulang, iklan platform lain dan pembelian yang tidak terlacak Meta.
- Meta bisa mencatat pembelian pada tanggal iklan dilihat atau diklik, bukan tanggal bayar (perlu verifikasi pada setelan akun). Baca total periode, bukan satu hari.

**Audit pixel Scalev.** Event `Purchase` pixel Scalev bisa terkirim saat order dibuat, sebelum lunas. Kalau begitu, nilai pembelian menurut Meta lebih tinggi dari uang masuk, ROAS Meta tampak lebih bagus dan sisa lapis 3 mengecil atau negatif.

- Halaman "Di luar iklan" menampilkan "X% event Purchase Meta berasal dari order yang belum lunas (30 hari)". X = belum lunas ber-`is_purchase_fb` ÷ semua order ber-`is_purchase_fb`. Di atas 5% ada peringatan bahwa lapis 2 dan 3 terlalu tinggi.
- Arti `is_purchase_fb` belum dijelaskan dokumen Scalev: dugaan, perlu konfirmasi.
- Live: worker memeriksa sekali sehari (slot 03.00 WIB, hanya bila `CONNECTORS_ENABLED=true`). Pemilik bisa menekan "Periksa sekarang" (butuh MFA segar, kena batas laju mutasi).
- Membaca `GET /v3/orders` saja (scope `order:list`), kolom `payment_status,is_purchase_fb,draft_time,gross_revenue`, 25 per halaman, paling banyak 400 halaman per toko.
- Yang disimpan (`scalev_pixel_audits`, satu baris per toko): jumlah dan nilai agregat. Tanpa ID order atau data pelanggan.
- Lunas = `paid`, `settled`, dan yang sudah direfund. Belum lunas = `unpaid`, `pending`, `failed`, `expired`. Order belum lunas masih bisa dibayar, dan order COD baru lunas setelah barang sampai, jadi angka bisa turun pada pemeriksaan berikutnya.
- Demo dan test memakai fixture sintetis (`app/src/demo/pixel-orders.ts`), tanpa panggilan ke Scalev.

**Status data lapis 2 dan 3.** Kolom `ad_insights.purchases` dan `purchase_value` kosong berarti belum diketahui, bukan nol. Klien Meta live meminta `actions` dan `action_values`. Aturan ambil per baris: `offsite_conversion.fb_pixel_purchase` bila ada, kalau tidak `purchase`; satu jenis saja, tidak pernah dijumlahkan. Tidak ada jenis pembelian = 0 (Meta menghilangkan aksi yang nol). Bentuk yang tidak dikenali atau jumlah tanpa nilai = kosong. Selama `META_PURCHASE_VALUE_VALIDATED` mati (bawaan), live menandai "belum tervalidasi di akun asli" di Performa iklan, Di luar iklan dan ekspornya. Nyalakan hanya setelah angkanya cocok dengan Ads Manager. Hari lama terisi setelah backfill atau cek ulang malam. Impor CSV cadangan tidak membawa nilai pembelian.

## 15. Koneksi Scalev dan Meta dari Pengaturan, rekonsiliasi harian (teruji lokal dengan sumber tiruan; belum dengan akun nyata)

Pemilik mengatur koneksi di **Pengaturan**, tanpa terminal dan tanpa SQL. Urutan produksi beserta gerbang keamanannya ada di `deploy/README-produksi.md` bagian 8 dan 9. Aplikasi hanya menyimpan **nama** variabel rahasia. Nilainya ditaruh Hermes di berkas env server, lalu kontainer `web` dan `worker` dibuat ulang (env baru tidak terbaca tanpa itu).

### Urutan menyambungkan Scalev (live)

1. Di Scalev, simpan (Save) webhook dengan URL `https://<domain>/api/webhooks/orderscalev`. Scalev hanya menerima satu URL per akun.
2. Hermes menaruh di berkas env server: `SCALEV_WEBHOOK_SIGNING_SECRET` (rahasia tanda tangan webhook dari Scalev), `SCALEV_API_KEY` (kunci baca order) dan `CONNECTORS_ENABLED=true`, lalu membuat ulang `web` dan `worker`. Worker butuh jalur keluar (`$EG up -d`, lihat `deploy/README-produksi.md` bagian 8). `CONNECTORS_ENABLED` juga membuka konektor lain yang sudah dikonfigurasi.
3. Pemilik membuka Pengaturan, panel **Koneksi Scalev** (toko yang aktif): isi ID toko Scalev, `env:SCALEV_WEBHOOK_SIGNING_SECRET`, `env:SCALEV_API_KEY`, centang aktif, simpan (diminta kode authenticator). Kedua baris "di server" harus berstatus **Ada**.
4. Panel **Tarik ulang order Scalev**: biarkan rentang 90 hari terakhir, tekan **Tarik ulang**. Status berubah jadi "Selesai" dengan hitungan baru/berubah/sama/gagal (tekan "Muat ulang status"). Tarik ulang tidak pernah membuat pesan WhatsApp pascapembelian.
5. Buat satu order tes, bayar, lalu pastikan order muncul di aplikasi dan jumlahnya sama dengan Scalev.

Nama referensi harus `env:SCALEV_...`. Nilai rahasia dan variabel lain ditolak.

**Lebih dari satu toko.** Hanya satu koneksi live yang boleh menerima webhook. Toko lain disimpan dengan referensi webhook kosong: order-nya masuk lewat tarik ulang dan rekonsiliasi harian saja (tertunda sampai sehari). ID toko Scalev tidak boleh dipakai dua toko. Ganti toko aktif lewat menu profil.

**Mematikan koneksi.** Hilangkan centang "aktif": webhook dijawab 503 (Scalev mengulang), rekonsiliasi, katalog dan audit pixel melewatinya.

### Rekonsiliasi harian

- Worker menjadwalkannya pukul 02.30 WIB untuk tiap koneksi Scalev live yang aktif (hanya bila `CONNECTORS_ENABLED=true`). Jendela: 3 hari ke belakang menurut waktu order terakhir diubah, ditambah order lunas yang fee-nya masih kosong.
- Order dihitung sekali saat pertama lunas; refund mengikuti waktu konfirmasi. Menjalankannya berulang aman.
- **Selisih** = order baru, atau berubah pada status, pembayaran, refund, item, total atau tanggal order. Fee, waktu pencairan order, pemetaan produk, kontak dan atribusi tidak dihitung. Selisih lebih dari 0 memunculkan alarm kritis "Rekonsiliasi order harian": kemungkinan ada webhook yang tidak sampai. Detail alarm menyebut alasannya. ID ordernya: `$DC exec -T worker npm run ops:selisih` (hanya baca), lalu cek order itu dan log webhook di Scalev. Alarm pulih bila run malam berikutnya bersih.
- Malam pertama setelah tersambung bisa berselisih karena order sebelum webhook dipasang. Tarik ulang lebih dulu.
- Daftar order Scalev tidak bisa disaring di server Scalev, jadi tiap run membaca semua halaman daftar. Lama run tumbuh bersama jumlah order (perlu diukur di akun nyata). Karena itu ambang "macet" dan "tertunda" antrean `reconcile` 6 jam.

### Akun iklan Meta

1. Hermes menaruh `META_ACCESS_TOKEN`, `META_GRAPH_VERSION` (mis. `v<mayor>.<minor>` yang sudah divalidasi), `META_AD_ACCOUNT_IDS` (angka tanpa `act_`, dipisah koma) dan `META_SYNC_ENABLED=true`, lalu membuat ulang `web` dan `worker`.
2. Pemilik membuka panel **Akun iklan Meta**, isi `act_<angka>`, simpan. Akun terhubung ke toko yang sedang aktif, status "Menunggu validasi" sampai sinkron pertama berhasil. Akun yang belum ada di `META_AD_ACCOUNT_IDS` ditandai dan tidak akan disinkronkan.
3. Menyimpan ulang atau mengaktifkan akun menghapus status "Akses gagal" sehingga sinkron mencobanya lagi.

## 16. Nomor HP pelanggan dari order Scalev (teruji lokal dengan data sintetis; nama bidang belum terbukti di akun nyata)

Order dari webhook dan tarik ulang menyimpan nomor pembeli sebagai identitas telepon terenkripsi, supaya balasan WhatsApp dan STOP terhubung ke kontak. Nomor berubah menambah identitas baru, yang lama tetap. Rincian dan risiko di [KEAMANAN.md](KEAMANAN.md). Butuh migrasi 1250.

Bidang yang dibaca, urut: `customer.phone`, `phone_number`, `whatsapp`, `mobile`; bila `customer` tanpa nomor, bidang yang sama pada `destination_address` lalu `shipping_address`.

Order lama diisi sekali dengan backfill. Keluarannya hanya angka dan nama bidang.

```sh
npm run scalev:nomor -- --sejak=YYYY-MM-DD                      # dry-run dari payload webhook tersimpan
npm run scalev:nomor -- --api --sejak=YYYY-MM-DD                # dry-run, baca detail order dari Scalev
npm run scalev:nomor -- --api --sejak=YYYY-MM-DD --terapkan     # menulis
```

Di server: `$UP exec -T worker npm run --silent scalev:nomor -- --api --sejak=YYYY-MM-DD` (`$UP` dari deploy/README-produksi.md). `--api` butuh `APP_MODE=live`, `CONNECTORS_ENABLED=true`, `SCALEV_API_KEY` dan jalan keluar ke `api.scalev.com`. Satu GET per kontak yang belum punya nomor (lebih bila order terbarunya tanpa nomor). Dry-run `--api` memakai kuota API sama seperti `--terapkan`. Tanpa `--sejak`: 30 hari.

Baca hasil dry-run sebelum `--terapkan`: bila "nomor valid: 0" sedangkan "tanpa bidang nomor" tinggi, nama bidang di payload nyata berbeda. Laporkan baris "nama bidang nomor terlihat", jangan terapkan.

