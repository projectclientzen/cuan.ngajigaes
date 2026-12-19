# Catatan Agen L: paket staging dan latihan Fase 1

Cabang: `agen/fase1-staging` (dari `main-g5fjx8` 93b13b2). Tanggal: 19 Des 2026.
Tidak ada VPS, domain, DNS, akun, token atau pesan nyata yang disentuh. `STATUS.md` dan `UJI.md` tidak diubah (urusan orkestrator).

## Yang dibuat

- `deploy/`: Dockerfile multi-stage (web standalone, worker, ops), `docker-compose.staging.yml`, nginx, Caddy, systemd, `env.staging.example`, `env.ops.example`, skrip backup/restore/retensi/gen-env, `README.md` pemasangan, `latihan/` (skrip latihan lokal).
- `app/next.config.ts`: `output: "standalone"` hanya bila `NG_STANDALONE=1`. Satu-satunya perubahan kode aplikasi. Tidak ada migrasi baru.
- Bukti: `eksekusi/bukti-ops/fase1-latihan/` (README dan log teks).
- `eksekusi/OPERASI.md` bagian 3, 4, 6, 10.

## Keputusan desain

- Jaringan: `edge` (proksi dan web), `backend` (`internal: true`, tanpa jalur keluar), `egress` (hanya backup). Hanya proksi menerbitkan 80/443. Konektor dibuka nanti dengan menambah `egress` ke worker tertentu atas izin pemilik.
- Rahasia dipisah: `env.staging` (app dan db) dan `env.ops` (kredensial penyimpanan luar, hanya kontainer backup). Kunci age pribadi tidak pernah ada di VPS.
- Backup baru masuk `/backup/pending`, dipindah ke `/backup` hanya setelah terbukti ada dan identik di tujuan (sha256 diunduh ulang). Alarm umur backup membaca `/backup`, jadi unggahan gagal menyalakan alarm.
- Healthcheck app memakai `/masuk` karena aplikasi tidak punya endpoint kesehatan. Menambahkannya mengubah kode aplikasi; ditunda.
- `deploy/.gitignore` menutup `env.staging`, `env.ops`, `*.pem`, `*.key`, `*.age` karena `.gitignore` akar hanya menutup `.env*`.

## Temuan yang perlu orkestrator tahu

1. Pembatasan laju login dapat dilewati bila proksi tidak menimpa `X-Forwarded-For` (terbukti: 26 kali 401 tanpa proksi, 429 mulai ke-21 dengan proksi). Proksi yang menimpa XFF adalah syarat keamanan, bukan opsi.
2. Snippet nginx di OPERASI versi lama kehilangan HSTS (dan Host/XFF bila `proxy_set_header` ditambah) di lokasi SSE karena pewarisan direktif nginx. Sudah dikoreksi di `deploy/nginx/` dan dicatat di bagian 3.
3. CPU database mencapai ~380% dari 4 vCPU pada 10 pengguna ringkasan (p95 2276 ms, margin 724 ms dari batas 3000). VPS dengan CPU lebih kecil kemungkinan melewati batas. Ini perkiraan, belum diuji.
4. `ringkasan-100k-kontainer.json` memuat bidang `lingkungan` bawaan `perf-run.ts` ("PostgreSQL lokal ... next start") yang tidak menggambarkan kontainer. Dijelaskan di README bukti; skripnya tidak diubah.
5. Integrasi: 306 lulus + 1 dilewati = 307, sama dengan dasar.

## Yang masih simulasi

TLS self-signed; penyimpanan luar VPS = `rclone serve s3` lokal (MinIO tidak bisa ditarik di sandbox); satu mesin; unit systemd tidak dijalankan; Caddy hanya diuji dengan `Caddyfile.berkas`, bukan ACME.

## Risiko

- Image `ops` 1,55 GB (karena postgres:16 + node + age + rclone). Bisa dipangkas nanti.
- Build image bergantung pada registry (Docker Hub, `proxy.golang.org` untuk age). Di VPS biasa lancar; belum diuji di luar sandbox.
- `deploy/latihan/siapkan.sh` membuat kunci age sekali pakai di luar repositori; jangan dipakai untuk staging nyata.
- Percobaan restore pertama gagal karena izin berkas kunci (non-root uid 1000). Sudah ditangani dan didokumentasikan; pemasang yang melewati langkah itu akan mengalami kegagalan yang sama.

## Tugas yang tersisa untuk pemilik dan orkestrator

- B6: sediakan VPS, domain staging, bucket luar VPS dan kunci age pribadi, lalu jalankan `deploy/README.md` dan ulangi pemeriksaan bagian 5 dan 7 di sana.
- Putuskan apakah endpoint kesehatan (`/api/health`) ditambahkan ke aplikasi.
