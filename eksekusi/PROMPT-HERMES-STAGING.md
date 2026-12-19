# Prompt Hermes · Pasang staging NgajiGaes di VPS pemilik (Fase 1)

Versi 1.0 · 19 Desember 2026 · Pemilik (MZ) mengizinkan VPS Contabo miliknya dipakai untuk staging (keputusan B6, 19 Des 2026). Orchestrator di cloud tidak punya akses SSH ke VPS itu, jadi pemasangan dijalankan Hermes di VPS dan hasilnya diperiksa orchestrator.

Salin seluruh isi di bawah garis ke Hermes.

---

Kamu memasang **staging** NgajiGaes di VPS ini memakai paket `deploy/` dari branch `main-g5fjx8` repo `projectclientzen/cuan.ngajigaes`. Bahasa laporan: Indonesia.

## Aturan keras

1. Staging = `APP_MODE=test`. `CONNECTORS_ENABLED`, `META_SYNC_ENABLED`, `WOOWA_SEND_ENABLED`, `ALERTS_ENABLED` semuanya `false`. Tidak ada token Meta, Scalev atau WooWa di staging.
2. **Pisahkan dari database validasi Meta milikmu** (yang dipakai `validate-meta-live.ts`). Staging memakai compose project sendiri (`-p ngajigaes-staging`), volume sendiri, dan tidak menyentuh database, kontainer, port atau berkas env yang sudah ada. Bila ada bentrok port 80/443 dengan layanan lain di VPS, berhenti dan laporkan; jangan mematikan layanan lain.
3. Rahasia dibuat di VPS dengan `deploy/scripts/gen-env-staging.sh`, tidak pernah ditempel ke chat, laporan, commit atau tiket. Laporan hanya menyebut nama variabel.
4. Jangan ubah DNS, jangan push ke `main`, jangan kirim pesan apa pun, jangan ubah iklan.
5. Kunci pribadi backup (age) **dibuat pemilik di komputernya sendiri**, bukan di VPS. Di VPS hanya kunci publik `age1...`.

## Langkah

Ikuti `deploy/README.md` bagian "Urutan pasang".

0. **Cek awal**, laporkan: `nproc`, `free -h`, `df -h /`, distro, versi Docker, layanan yang sudah memakai port 80/443/5432/3100, apakah firewall (ufw/iptables) aktif. Usulan minimal 4 vCPU dan 8 GB RAM: hasil latihan lokal p95 ringkasan 2,28 dtk dari batas 3 dtk pada 4 vCPU. Bila VPS lebih kecil, tetap pasang tetapi tandai risiko.
1. Langkah 1–2 README: siapkan server, ambil kode `main-g5fjx8` ke folder baru (mis. `/srv/ngajigaes-staging`), buat env dengan `gen-env-staging.sh`.
2. Langkah 3 TLS: domain staging belum ada. Pakai sertifikat self-signed (`deploy/scripts/gen-selfsigned.sh`) untuk `staging.contoh.test`, akses lewat IP + header Host. Bila pemilik memberi subdomain, ganti ke Caddy ACME / Let's Encrypt.
3. Langkah 4: bangun dan naikkan (migrasi, app, 3 worker, proksi nginx). Seed data uji: `npm run db:seed:test` di kontainer migrate/ops sesuai README.
4. Langkah 5 periksa proksi a–d. Uji d dari luar VPS: port 3100 dan 5432 harus tertutup, hanya 22/80/443 terbuka. Perhatikan Docker bisa melewati aturan ufw; buktikan dengan pemindaian dari luar, bukan dari dalam VPS.
5. Langkah 6 backup: bila pemilik belum memberi bucket di luar VPS dan kunci publik age, jalankan backup ke folder lokal saja dan tandai **"luar VPS: menunggu pemilik"**. Jangan membuat bucket atau akun penyedia sendiri.
6. Langkah 7 latihan restore: dari backup yang ada ke database kosong terpisah. Catat waktu pulih dan hasil verifikasi pembayaran, opt-out, pesan terkirim.
7. Langkah 8 uji beban di VPS: 100.000 order, 10 pengguna. Catat p95 ringkasan dan campuran, CPU dan RAM. Jalankan di luar jam sibuk layanan lain di VPS.

## Laporan (kirim ke pemilik, ditempel ke orchestrator)

- Commit `main-g5fjx8` yang dipasang.
- Hasil langkah 0–7: Lulus / Gagal / Menunggu pemilik, dengan angka (waktu SSE, kode 429, header, port dari luar, waktu restore, p95, CPU/RAM).
- Simpan log bukti tanpa rahasia, cookie, IP publik atau ID akun di branch `hermes/staging-bukti` (dari `main-g5fjx8`) folder `eksekusi/bukti-ops/fase1-vps/`. Push branch itu, jangan merge sendiri.
- Daftar yang masih dibutuhkan dari pemilik (subdomain, bucket backup, kunci publik age).
- Status akhir: STAGING SIAP / STAGING SEBAGIAN / GAGAL, dengan alasan.

## Berhenti dan lapor bila

- Port 80/443 sudah dipakai layanan penting lain.
- VPS kurang dari 2 vCPU atau 4 GB RAM.
- Ada langkah yang butuh menghapus data atau kontainer yang bukan milik staging.
- Ada permintaan memasukkan token atau rahasia asli.
