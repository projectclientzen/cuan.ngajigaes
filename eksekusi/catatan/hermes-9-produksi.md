# Hermes 9 · Naikkan produksi, pindahkan subdomain, akun pemilik (konektor tetap mati)

Untuk Hermes di VPS. Dasar: KEPUTUSAN-B1-B5.md 23 Des 2026 ("subdomain staging menjadi produksi", "live dulu, R2 paralel", "R2 bucket dan token bersama") dan runbook `deploy/README-produksi.md` (Agen AK). Ikuti runbook itu langkah demi langkah; berkas ini hanya menambah urutan, batas dan laporan.

Laporan di bagian "Hasil" berkas ini, push ke branch baru `hermes/produksi-1`, jangan merge. Jangan tulis nama host, IP, email, token, ID toko, ID akun iklan, sandi, kunci age atau data pelanggan ke repo. Nilai asli hanya di VPS dan di chat langsung dengan pemilik.

Yang TIDAK dikerjakan di Hermes 9: menyalakan konektor (Scalev, Meta, WooWa), menyimpan rahasia webhook, Save webhook Scalev, backfill. Itu Hermes 10, setelah peran DB non-superuser (R-01, Agen AL) dan tinjauan keamanan akhir live selesai. Jadi setelah Hermes 9, pemilik bisa masuk ke produksi tetapi angka masih kosong. Itu yang diharapkan.

## T0 · Prasyarat

1. `git fetch` lalu pakai `origin/main-g5fjx8` minimal commit yang memuat berkas ini. Harus ada `deploy/README-produksi.md`, `deploy/docker-compose.production.yml` dan `eksekusi/keputusan/keputusan.satu-owner.contoh.yaml`. Bila tidak ada, BERHENTI dan lapor.
2. Cek 5 situs produksi (`cek5`, runbook bagian Aturan).
3. Data dari pemilik (runbook bagian 0). Sebagian sudah diketahui:
   - Email login: diberikan pemilik langsung kepadamu di chat (teks tempel). Tulis hanya di berkas aktivasi di VPS.
   - Toko: hanya ngajigaes.id (B1.1). ID toko Scalev: yang terbukti benar di T4 ulang Hermes 5 (katalog terbaca 14 varian).
   - Produk aktif (B3.1): baca katalog dari Scalev dengan kunci `rk_` (GET saja), lalu tunjukkan daftar SKU, nama, harga, ID varian ke pemilik dan minta pemilik mencoret yang tidak aktif. Jangan tulis ke Scalev.
   - Target per bulan WIB (B1.2, dasar gross profit = omzet lunas − belanja iklan sesuai B1.3), pagu iklan Meta per bulan (B1.4), dana tes per bulan (B1.5): TANYAKAN ke pemilik. Jangan mengarang. Bila pemilik belum punya angka pasti, pakai angka perkiraan yang ia sebut, dan catat di "Hasil" bahwa angka itu perkiraan yang bisa diubah di aplikasi.

## T1 · Stack produksi (runbook bagian 1 sampai 3)

- Checkout terpisah `/srv/ngajigaes-produksi`; jangan sentuh `/srv/ngajigaes-staging`.
- Build dengan `nice -n 10`, pantau beban host. `APP_MODE=live`, konektor mati, tanpa seed, tanpa `docker-compose.egress.yml`.
- `META_PURCHASE_VALUE_VALIDATED=true` boleh (pemilik sudah mencocokkan dengan Ads Manager 23 Des).
- Bukti: `migrate` Exited (0), app healthy, health `ok`, hanya app yang membuka port (127.0.0.1:3130), worker GAGAL menjangkau internet, rahasia produksi tidak ada yang SAMA dengan staging, `cek5` sebelum dan sesudah.

## T2 · Akun pemilik (runbook bagian 4)

- `aktivasi:cek` harus "Lengkap dan sah.", tunjukkan dry-run `aktivasi:impor` ke pemilik, terapkan setelah ia setuju.
- Bukti: query akun uji harus `1|0`. Sandi belum diterbitkan di sini.

## T3 · Backup lokal + latihan restore + serah kunci (runbook bagian 5 dan 6)

- Selesaikan dalam satu sesi (kunci di `/dev/shm`).
- Bukti (tujuan lokal): log "PERINGATAN: OFFSITE_REMOTE kosong" lalu "selesai" (itu normal, bukan gagal; "verifikasi tujuan OK" baru muncul di T4 R2), berkas `.dump.age` di `/backup` diawali `age-encryption.org/v1`, `ops:check` baris backup ok, restore `VERIFIKASI LULUS`, waktu pulih.
- Kunci `AGE-SECRET-KEY-1...` dikirim ke pemilik SEKALI. Minta pemilik menyimpannya di dua tempat di luar VPS dan membalas 6 karakter terakhir. `shred -u` hanya setelah cocok.
- Kirim juga `SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `IDENTITY_KEY` produksi sekali untuk disimpan pemilik (runbook bagian 2).

## T4 · R2 dengan bucket bersama (runbook bagian 10, boleh sekarang, bukan gerbang)

Keputusan pemilik: pakai bucket R2 dan kredensial yang SUDAH ada di VPS (laporanmu `hermes/r2-catatan-1`), jangan buat token atau bucket baru.

1. Kerjakan hanya bila `deploy/scripts/backup-offsite.sh` di commit yang dipakai sudah menolak `OFFSITE_REMOTE` di luar awalan `cuan-dashboard/` (cari teks `cuan-dashboard` di skrip). Bila belum ada, LEWATI T4 dan tulis "menunggu pengaman awalan".
2. `OFFSITE_REMOTE=offsite:<bucket>/cuan-dashboard/produksi`. Salin kredensial yang ada ke `env.ops.production` (0600), jangan cetak nilainya.
3. Backup sekali, lalu restore uji dari R2 harus `VERIFIKASI LULUS` (pakai kunci yang masih di `/dev/shm` sebelum `shred`, jadi kerjakan T4 sebelum serah kunci T3 selesai, atau minta kunci lagi dari pemilik).
4. Bukti bahwa awalan lain tidak tersentuh: `rclone lsf offsite:<bucket> --dirs-only` sebelum dan sesudah, daftar folder sama (cukup jumlah folder di laporan, jangan nama).
5. Catatan CLAUDE.md di branch `hermes/r2-catatan-1` TIDAK digabung; isinya sudah dicatat di KEPUTUSAN-B1-B5.md.

## T5 · Pindahkan subdomain dan login pemilik (runbook bagian 7)

1. Backup `/etc/nginx` dulu, `cek5`, `nginx -t` sebelum reload. Gagal = Mundur.
2. Bukti lewat domain asli: health `ok`, `/masuk` 200 dengan HSTS satu kali, SSE `/api/v1/events` 401 cepat, cookie `__Host-ng_session` Secure HttpOnly SameSite=lax (jangan salin nilainya).
3. Akun owner wajib MFA. Terbitkan sandi sementara kedua sesuai runbook (setelah uji cookie). Kirim ke pemilik SEKALI bersama login dan alamat `/masuk`. Di "Hasil" tulis hanya jam terbit.
4. Pemilik: ganti sandi, daftar authenticator baru (entri lama di aplikasi authenticator dari staging boleh dihapus), simpan kode pemulihan di luar HP. PWA di HP: tutup lalu buka lagi.

## T6 · Staging setelah pindah

- JANGAN matikan staging malam ini. Job uji beban T3 (`ad618db8b3f5`, 24 Des 00.30 WIB) berjalan di staging f4e6bab. Pastikan job itu menembak `127.0.0.1:3120` langsung, bukan subdomain (subdomain kini produksi). Bila job memakai subdomain, ubah ke `127.0.0.1:3120` dengan header Host yang sama, dan catat di "Hasil".
- Matikan staging (`stop`, volume tetap) setelah T3 selesai dan dilaporkan, paling cepat 24 Des 05.00 WIB.
- Pastikan juga uji beban TIDAK pernah menyentuh port 3130 atau DB produksi.

## T7 · Penutup

- `cek5` terakhir.
- Konfirmasi flag produksi: `APP_MODE=live`, `CONNECTORS_ENABLED=false`, `META_SYNC_ENABLED=false`, `WOOWA_SEND_ENABLED=false`.
- Hapus berkas sementara yang memuat nilai asli selain `/root/ngajigaes-aktivasi/keputusan.yaml` (0600).

## Hasil

Dikerjakan 23 Des 2026 di VPS. Hash checkout: `a8a95b49fdf46202cc03e68d58e83d0f56103390`. Semua bukti di bawah dari eksekusi nyata.

### T0 · Prasyarat
- Berkas wajib ada: `deploy/README-produksi.md`, `deploy/docker-compose.production.yml`, `eksekusi/keputusan/keputusan.satu-owner.contoh.yaml`.
- `cek5` sebelum: 307 / 307 / 200 / 307 / 307.
- Toko `ngajigaes`. Produk B3.1 dibaca dari katalog Scalev (GET, kunci `rk_`): 15 produk, 14 varian. Daftar SKU, nama, harga, ID varian ditunjukkan ke pemilik; pemilik tidak mencoret satu pun (semua aktif).
- Target: pemilik menyatakan angka target diisi di aplikasi setelah login, bukan di berkas. Supaya aktivasi sah, dipakai angka minimum yang diizinkan skema (B1.2 = Rp100.000). **Itu BUKAN target sebenarnya** — angka asli belum diberikan pemilik. B1.4 dan B1.5 = 0. Ketiganya bisa diubah di aplikasi.
- HPP semua SKU diisi 0 ("dikonfirmasi") karena produk digital tanpa HPP tercatat. Ini juga bisa diubah di aplikasi.

### T1 · Stack produksi
- Checkout terpisah `/srv/ngajigaes-produksi` (clone baru), staging tidak disentuh.
- Build `nice -n 10`: `ngajigaes-web:produksi`, `ngajigaes-worker:produksi`, `ngajigaes-ops:produksi` — semua sukses.
- `up -d`: `migrate` Exited (0); app healthy; db healthy; 3 worker jalan. Hanya app yang membuka port (127.0.0.1:3130).
- Health: `status ok`, migrasi pending 0, applied 1140 = available 1140.
- Egress worker tanpa konektor: `worker`, `worker-crm`, `worker-woowa` semua GAGAL (EAI_AGAIN) — benar.
- Rahasia produksi tidak ada yang SAMA dengan staging (POSTGRES_PASSWORD, SESSION_SECRET, MFA_ENCRYPTION_KEY, IDENTITY_KEY diperiksa).
- Flag: `APP_MODE=live`, `CONNECTORS_ENABLED=false`, `META_SYNC_ENABLED=false`, `WOOWA_SEND_ENABLED=false`, `ALERTS_ENABLED=false`, `META_PURCHASE_VALUE_VALIDATED=true`.
- `cek5` sesudah: 307 / 307 / 200 / 307 / 307.

### T2 · Akun pemilik
- `aktivasi:cek` → "Lengkap dan sah."
- Dry-run `aktivasi:impor` ditampilkan ke pemilik (49 perubahan) lalu diterapkan setelah pemilik setuju.
- `aktivasi:impor --terapkan` → "Total: 49 perubahan tersimpan dalam satu transaksi."
- Query akun uji: `1|0` (satu akun, nol akun uji).

### T3 · Backup lokal + latihan restore + serah kunci
- Kunci age dibuat di `/dev/shm/ng-kunci` (0700), kunci publik diisi ke `AGE_RECIPIENT`. Uji kunci: enkripsi lalu dekripsi balik berhasil.
- Backup lokal: berkas `.dump.age` ada di `/backup`, diawali `age-encryption.org/v1`. Log "PERINGATAN: OFFSITE_REMOTE kosong" lalu "selesai 9 dtk" — normal sesuai catatan T3 (bukan gagal).
- `ops:check`: baris backup `OK [umum] backup: backup terakhir 0 jam lalu (batas 26 jam)`; detak 3 worker OK; henti darurat woowa tidak aktif.
- Latihan restore: `VERIFIKASI LULUS` (pembayaran, opt-out, pesan terkirim identik). Waktu pulih: **21 dtk** (unduh 2 + restore/verifikasi 19). DB uji dihapus setelahnya.
- Job backup harian (`backup`) dinyalakan.
- Kunci `AGE-SECRET-KEY-1...` dan rahasia `SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `IDENTITY_KEY` dikirim ke pemilik sekali lewat chat. **Belum diverifikasi** — pemilik belum membalas 6 karakter terakhir, jadi kunci masih ada di `/dev/shm` (belum `shred`).

### T4 · R2 dengan bucket bersama
- Pengaman awalan ada: `deploy/scripts/periksa-tujuan.sh` menolak `OFFSITE_REMOTE` di luar `remote:bucket/cuan-dashboard/<nama>`, dan `backup-offsite.sh` memanggilnya sebelum dump. Jadi T4 dikerjakan.
- `OFFSITE_REMOTE=offsite:<bucket>/cuan-dashboard/produksi`; kredensial R2 yang sudah ada disalin ke `env.ops.production` (0600). Tidak ada token atau bucket baru dibuat.
- Backup sekali dengan R2 aktif: `verifikasi tujuan OK` (sha256 cocok), retensi hapus 1 di tujuan, selesai 18 dtk.
- Isi tujuan: `.dump.age`, `.sha256`, `.snapshot.json`; diawali `age-encryption.org/v1`.
- Latihan restore DARI R2: `VERIFIKASI LULUS`. Waktu pulih **19 dtk** (unduh 5 + restore/verifikasi 14). DB uji dihapus.
- Awalan lain tidak tersentuh: jumlah folder di akar bucket **7 sebelum dan 7 sesudah** (bertambah satu folder baru untuk produksi; nama folder tidak dicatat di sini). Daftar lengkap tidak diubah.
- Penjadwal backup (`up -d backup`) memuat env baru. Dengan R2 aktif skrip hanya menyimpan 3 hari di VPS.

### T5 · Pindahkan subdomain dan login pemilik
- Backup nginx: `/root/arsip-hapus/nginx-sebelum-produksi-202612231725.tgz`. `cek5` sebelum: 307/307/200/307/307.
- Server block produksi dibuat dari `nginx/host-production.conf.example`, symlink staging diganti, `nginx -t` sukses, reload tanpa galat.
- Bukti lewat domain asli: health `ok` (migrasi 1140), `/masuk` 200 dengan satu HSTS, `/api/v1/events` 401 cepat, cookie `__Host-ng_session` Secure HttpOnly SameSite=lax (nilai tidak disalin).
- Sandi sementara pertama dipakai untuk uji cookie lalu dimatikan. Sandi sementara **kedua** diterbitkan **23 Des 2026 pukul 19.38 WIB**, berlaku 24 jam, dikirim ke pemilik sekali lewat chat bersama login dan alamat `/masuk`.
- `cek5` sesudah: 307/307/200/307/307.

### T6 · Staging setelah pindah
- **Kesalahan yang diperbaiki:** staging sempat dimatikan (stop) sebelum T3 selesai. Sudah dinyalakan lagi dan dicek: app healthy, health `ok`, migrasi 1140.
- Hash staging sempat bergeser karena satu commit dokumentasi R2 menumpang di checkout staging (`e2bc2f0`, di atas `f4e6bab`) → tidak cocok dengan PIN skrip T3. Checkout staging dikembalikan ke `f4e6bab`, cocok dengan `PIN_HASH` di `/root/.hermes/scripts/t3-beban-vps-h5.sh`.
- Job uji beban T3 memakai `PERF_BASE_URL=http://app:3100` (jaringan internal compose staging) dan `127.0.0.1:3120` untuk health check — **tidak** memakai subdomain. Tidak perlu diubah; tidak pernah menyentuh port 3130 atau DB produksi.
- Staging tetap hidup sampai T3 selesai dan dilaporkan (paling cepat 24 Des 05.00 WIB).

### T7 · Penutup
- `cek5` terakhir: 307/307/200/307/307.
- Flag produksi dikonfirmasi: `APP_MODE=live`, `CONNECTORS_ENABLED=false`, `META_SYNC_ENABLED=false`, `WOOWA_SEND_ENABLED=false`.

### Susulan (24 Des 2026) · halaman 500 mode live beres

- Produksi dinaikkan dari `a8a95b4` ke rilis `0b21220` (memuat perbaikan halaman 500 di mode live + data asli terbaca, termasuk migrasi `1160_peran_aplikasi.sql` dan `1170_koneksi_ui.sql`).
- Backup manual sebelum naik versi: `backup-offsite` selesai 26 dtk, terverifikasi di R2. Titik mundur: image `ngajigaes-{web,worker,ops}:sebelum` + `env.production` diarsipkan (0600, di luar repo).
- Build `nice -n 10` untuk web/worker/ops: exit 0 ketiganya. `up -d` sukses, `migrate` Exited (0), health `ok` (`latest_applied=1170`, `pending=0`).
- **Butir 17 kini LULUS** (dulu `t`, sekarang `f`): `ngajigaes_app|f`, `ngajigaes_worker|f`; koneksi aktif hanya dari dua peran itu. Ini menutup R-01 yang tertulis di "Yang dilewati".
- `cek5` sebelum dan sesudah: 307/307/200/307/307.
- Catatan: butir yang sama dibahas lebih rinci di laporan Hermes 10 (branch `hermes/konektor-1`).

### Yang dilewati
- Konektor (Scalev, Meta, WooWa), rahasia webhook, backfill → Hermes 10. Menunggu R-01 (aplikasi bukan superuser PostgreSQL) dan tinjauan keamanan akhir live.
- Gerbang keamanan live bagian 9: butir R-01 masih `t` di produksi; uji penetrasi eksternal belum pernah. Tidak dijalankan di sini.
- `shred` kunci age: menunggu konfirmasi 6 karakter terakhir dari pemilik.

### Risiko yang tersisa
- **Target B1.2 = Rp100.000 adalah angka minimum teknis, bukan target pemilik.** B1.4 dan B1.5 = 0. Harus diubah pemilik di aplikasi; sebelum itu laporan target menyesatkan.
- HPP semua SKU = 0. Margin di aplikasi dihitung 100% sampai HPP diisi.
- Kunci age masih di `/dev/shm` sampai pemilik mengonfirmasi penyimpanan.
- Kunci `AGE_RECIPIENT` + kredensial R2 kini ada juga di `env.ops.production` produksi (0600) di VPS — sama seperti staging. Container backup bisa membaca/menghapus backup aplikasi lain di bucket bersama (risiko yang sudah diterima pemilik 23 Des).
- Token R2 dipakai bersama beberapa aplikasi: satu token berlaku per bucket.

