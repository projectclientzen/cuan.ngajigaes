# Hermes 9 · Naikkan produksi, pindahkan subdomain, akun pemilik (konektor tetap mati)

Untuk Hermes di VPS. Dasar: KEPUTUSAN-B1-B5.md 23 Des 2026 ("subdomain staging menjadi produksi", "live dulu, R2 paralel", "R2 bucket dan token bersama") dan runbook `deploy/README-produksi.md` (Agen AK). Ikuti runbook itu langkah demi langkah; berkas ini hanya menambah urutan, batas dan laporan.

Laporan di bagian "Hasil" berkas ini, push ke branch baru `hermes/produksi-1`, jangan merge. Jangan tulis nama host, IP, email, token, ID toko, ID akun iklan, sandi, kunci age atau data pelanggan ke repo. Nilai asli hanya di VPS dan di chat langsung dengan pemilik.

Yang TIDAK dikerjakan di Hermes 9: menyalakan konektor (Scalev, Meta, WooWa), menyimpan rahasia webhook, Save webhook Scalev, backfill. Itu Hermes 10, setelah tinjauan keamanan akhir live selesai. Jadi setelah Hermes 9, pemilik bisa masuk ke produksi tetapi angka masih kosong. Itu yang diharapkan.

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
- Sejak bdab4a3 produksi langsung memakai peran DB non-superuser (R-01, Agen AL): `gen-env-staging.sh production` mengisi 3 sandi peran, layanan `roles` jalan sebelum `migrate`. Bila produksi sudah terlanjur dinaikkan dengan commit sebelum bdab4a3, pakai bagian README-produksi "Pasang peran DB pada produksi yang SUDAH berjalan".
- Bukti: `roles` dan `migrate` Exited (0), gerbang butir 12 (peran app dan worker `rolsuper=f`, koneksi aplikasi hanya dua peran itu), app healthy, health `ok`, hanya app yang membuka port (127.0.0.1:3130), worker GAGAL menjangkau internet, rahasia produksi tidak ada yang SAMA dengan staging, `cek5` sebelum dan sesudah.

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

(diisi Hermes: hash, angka bukti per T, waktu pulih, jam terbit sandi, apa yang dilewati dan kenapa, risiko yang tersisa)
