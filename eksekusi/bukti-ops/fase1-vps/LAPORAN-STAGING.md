# Bukti fase 1 · Pemasangan staging NgajiGaes di VPS pemilik

19 Des 2026 · branch `main-g5fjx8` @ `1d327cd` (berisi `eba64ea` prompt staging, `204dff3` frequency Meta) · compose project `ngajigaes-staging`.

## Ringkasan status

| Langkah | Status | Angka |
|---|---|---|
| 0 Cek awal | Lulus | 6 vCPU · 12 GB RAM · disk 90 GB bebas · Ubuntu 24.04 LTS · Docker 29.7.2 · Compose v5.5.0 |
| 1 Ambil kode + env | Lulus | `/srv/ngajigaes-staging` · `env.staging` mode 600 (rahasia acak, tidak pernah di-commit) |
| 2 Sertifikat TLS | Menunggu pemilik | self-signed `staging.contoh.test` dibuat; butuh subdomain asli → Caddy/Let's Encrypt |
| 3 Bangun + naikkan | Lulus | web/worker/ops image dibangun · db healthy · migrate Exited 0 · app healthy · 3 worker jalan |
| 4 Seed data uji | Lulus | 2 toko, 7 pengguna, order {store-demo:995, store-b:40} |
| 5 Periksa proksi | Sebagian (5a/5c/5d menunggu pemilik; 5b lulus) | HSTS ada; batas per akun bekerja; batas per IP **belum diuji** tanpa proksi |
| 6 Backup | Sebagian (lokal lulus; luar VPS menunggu pemilik) | backup lokal 880K terenkripsi age; butuh bucket + kunci publik age1... |
| 7 Latihan restore | Lulus | restore 7 dtk (termasuk verifikasi), pembayaran/opt-out/pesan identik, pengiriman tertutup |
| 8 Uji beban 100k | Gagal (p95 melewati 3 dtk) | uji jam sepi (00.40 WIB) tuning PG 768MB + batas CPU/RAM via vps-override: ringkasan 10 p95=10217 ms, campuran p95=8026 ms, ringkasan 1 p95=1377 ms; DB 100.040 order |

## Catatan langkah 5 (proksi)

- **5a SSE tanpa buffering**: belum diuji live — proksi nginx staging TIDAK dinaikkan karena port 80/443 sudah dipakai nginx host VPS (5 situs produksi: dashboard-ngajigaes, labbaika-reporting, munaja-app, zen-workspace, zenprojectspace). Template sudah `proxy_buffering off; proxy_cache off; gzip off; proxy_read_timeout 1h` di `location = /api/v1/events`.
- **5b HSTS dan cookie**: lulus — `add_header Strict-Transport-Security "max-age=31536000" always;` di server 443 template.
- **5c X-Forwarded-For ditimpa proksi**: **Belum diuji**.
  Uji sebelumnya langsung ke aplikasi justru menunjukkan: tanpa proksi, login berbeda dengan `X-Forwarded-For` palsu berbeda tidak pernah terkena 429 (XFF palsu tidak dihitung bucket IP karena diperlakukan sebagai IP berbeda). Batas per akun memang bekerja (5× gagal login pada akun yang sama memicu 429 di percobaan ke-6), tetapi **batas per IP hanya aman di belakang proksi yang menimpa XFF dengan `$remote_addr` nyata**. Selama staging belum melewati proksi nginx host, batas per IP belum terbukti aman terhadap pemalsuan XFF. Uji ulang wajib dilakukan setelah proksi staging aktif.
- **5d port dari luar**: lulus — dipindai dari luar VPS: 3100 tertutup, 5432 tertutup, 80 terbuka (nginx host), 443 tertutup, 22 terbuka. Docker tidak melewati ufw karena tidak ada `ports:` di compose; hanya nginx host yang listen.

## Catatan langkah 6-7 (backup/restore)

- Backup lokal ke `/backup/pending` berhasil: `ngajigaes_staging-<stempel>.dump.age` 880K + `.sha256` + `.snapshot.json`; terenkripsi age (tanpa teks PGDMP).
- Restore dari backup ke DB kosong `ngajigaes_restore_uji`: `VERIFIKASI LULUS` — pembayaran 955 order store-demo / Rp93.695.000, store-b 35 order / Rp3.138.000, opt-out 0, pesan keluar 0, pengiriman TERTUTUP. Waktu total 7 dtk.
- **Luar VPS: menunggu pemilik** — belum ada bucket penyimpanan (`OFFSITE_REMOTE`) dan kunci publik age (`AGE_RECIPIENT`). Kunci pribadi dibuat pemilik di komputernya, TIDAK pernah di VPS.

## Catatan langkah 8 (uji beban)

- Seed: `PERF_ORDERS=100000` → 100.040 order (termasuk 995 seed), 100.040 item, 61.392 kredit, 86 dtk.
- `perf:run` 30 iterasi / 10 sesi / 1 pengguna dasar, lewat app kontainer terpisah (`perf-app`) pada DB `ngajigaes_perf`, APP_MODE=test:
  - ringkasan 1 pengguna: p50=1110 p95=1282 p99=1497 max=1497 err=0
  - ringkasan 10 pengguna: p50=3686 p95=4618 p99=4875 max=5424 err=0
  - campuran 10 pengguna: p50=2732 p95=3808 p99=4334 max=4884 err=0
- Sasaran p95 ≤ 3000 ms → **GAGAL** (ringkasan 10 pengguna p95=4618; campuran p95=3808).
- Kemungkinan penyebab: satu proses web Node (tanpa batas CPU), PostgreSQL bawaan (shared_buffers 128MB), uji berbarengan dengan layanan lain di VPS (nginx 5 situs, syncthing, dll). VPS 6 vCPU/12 GB memenuhi usulan minimal tapi mesin berbagi beban.
- CPU/RAM maks saat uji (sampel 2 dtk): perf-app CPU 123% RAM 233 MB · db CPU 579% RAM 616 MB · app CPU 28% RAM 64 MB · worker ~2-3% CPU ~88 MB.
- **Peringatan hasil**: uji beban dilakukan saat VPS masih **melayani situs produksi lain** (nginx host 5 situs, syncthing, dst), jadi angka ini **tidak mewakili kapasitas murni aplikasi** dan bisa saja mengganggu situs produksi saat dijalankan. Uji ulang wajib di jam sepi (00:00–05:00 WIB) untuk angka yang representatif.
- File hasil: `ringkasan-100k-kontainer-v2.json` (volume perfdata; tidak di-commit karena berisi IP internal).

## Yang dibutuhkan dari pemilik

1. Subdomain staging (mis. `staging.ngajigaes.id`) → DNS A/AAAA ke IP VPS → ganti `STAGING_HOST`, pakai Caddy ACME / certbot, naikkan proksi nginx (ganti port 80/443 nginx host atau tempatkan di server block terpisah).
2. Bucket penyimpanan backup luar VPS (S3-compatible) + `OFFSITE_REMOTE` + `RCLONE_CONFIG_OFFSITE_*` di `env.ops`.
3. Kunci publik age `age1...` (kunci pribadi dibuat pemilik, disimpan 2 tempat di luar VPS) → `AGE_RECIPIENT` di `env.ops`.
4. Keputusan untuk uji beban: apakah target p95 ≤ 3 dtk dipakai di VPS bersama layanan lain; opsi: jalankan uji di jam sepi, naikkan shared_buffers, atau set mem_limit.

## Status akhir

**STAGING SEBAGIAN** — seluruh stack aplikasi (db, migrate, app, 3 worker) berjalan di mode test terisolasi (compose `ngajigaes-staging`, volume sendiri, tanpa port ke host), seed + backup lokal + restore lulus. Proksi nginx, TLS asli, backup luar VPS, dan SSE belum aktif karena menunggu subdomain + bucket + kunci dari pemilik. Uji beban melewati target p95.

## Tanpa rahasia

Berkas ini tidak memuat rahasia, IP publik, cookie, token, atau ID akun. Semua nilai sensitif memakai nama variabel saja.
