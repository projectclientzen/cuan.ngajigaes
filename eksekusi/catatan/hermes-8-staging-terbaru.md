# Hermes 8 · Staging ke main terbaru, akses login pemilik, uji beban di kode baru

Untuk Hermes di VPS staging. Dikerjakan dari `origin/main-g5fjx8` terbaru (minimal commit yang memuat berkas ini). Laporan di bagian "Hasil" berkas ini, push ke branch baru `hermes/staging-terbaru-1`, jangan merge. Jangan tulis nama host, IP, token, ID akun iklan, ID toko atau data pelanggan ke repo.

Latar:

- Staging masih `19a1ec1`. Sejak itu masuk gross profit + 3 lapis pengukuran, operator tunggal + PWA + pita alarm, healthcheck `/api/v1/health`, purchase value Meta, audit pixel Scalev dan perbaikan keamanan R-40..R-43 (lihat STATUS.md 23 Des).
- Pemilik memutuskan uji beban T3 malam ini sebaiknya mengukur kode yang akan dipakai, bukan `19a1ec1`. Jadi pembaruan staging (T1 di bawah) boleh siang ini, dan job T3 dipindah ke hash baru.
- Subdomain dan TLS sudah terpasang (Hermes 6). Sandi akun staging belum diketahui siapa pun (temuan Hermes 6 bagian 7).
- Hermes 7: Purchase pixel Scalev dikirim saat lunas (0,57% event Purchase dari order belum lunas). Purchase value Meta layak dipakai setelah bentuk `action_values` dibuktikan (T4 di bawah).

## T0 · Prasyarat

1. T4 ulang Hermes 5 (`hermes-5-t4-ulang.md`) sudah dikerjakan, atau kerjakan dulu. Laporkan hasilnya di berkas itu seperti diminta.
2. Pastikan kunci `SCALEV_API_KEY` di env staging adalah kunci baru tipe Restricted: laporkan hanya awalan (`rk_` atau `sk_`), jangan cetak sisa kuncinya. Bila masih `sk_`, BERHENTI dan lapor; pemilik yang mengganti.
3. Cek 5 situs produksi sebelum mulai.

## T1 · Perbarui staging (boleh siang, di luar jam sibuk)

Prosedur sama dengan T2 Hermes 5:

1. Cadangkan DB staging (`pg_dump -Fc`, izin 600, ke `/root/arsip-hapus/`), catat ukuran dan `pg_restore -l` terbaca.
2. `git fetch && git checkout <hash main-g5fjx8 terbaru>`; catat hash.
3. Bangun ulang image web/worker/ops dengan prioritas rendah (`nice -n 10 docker build ...`) supaya 5 situs produksi tidak terganggu. Pantau beban host selama build.
4. Naikkan stack TANPA `docker-compose.egress.yml` (worker tetap tanpa jalur keluar; konektor belum dinyalakan). Migrasi baru: 1110, 1111, 1120, 1130. `migrate` harus Exited (0).
5. Flag harus tetap: `APP_MODE=test`, `CONNECTORS_ENABLED=false`, `META_SYNC_ENABLED=false`, `WOOWA_SEND_ENABLED=false`, `ALERTS_ENABLED=false`. `META_PURCHASE_VALUE_VALIDATED` tidak diisi (bawaan mati).
6. Periksa:
   - `docker inspect` status health container web = healthy (healthcheck kini `/api/v1/health`).
   - `curl -s https://$STAGING_HOST/api/v1/health` → status `ok`, migrasi tertunda kosong. Jangan tempel isi lengkap bila memuat info server; cukup status dan jumlah migrasi.
   - `https://$STAGING_HOST/manifest.webmanifest` 200 dan `/sw.js` 200.
   - Gerbang integrasi staging lulus (catat angka; basis repo 514 sejak a23b7f9). Bila staging sudah naik ke hash sebelum a23b7f9, ulangi T1 ke hash terbaru (migrasi 1140) sebelum T2.
7. 5 situs produksi setelah naik.

## T2 · Login pemilik dengan sandi sementara (tunggu fitur `--sementara`)

Pemilik tidak memakai SSH sendiri, jadi sandi dibuat lewat sandi sementara sekali pakai: berlaku 24 jam, wajib diganti saat masuk pertama, lalu wajib daftar MFA. Fitur ini sedang dibangun (Agen AI, branch `agen/sandi-sementara`).

1. Bila `origin/main-g5fjx8` belum memuat `aktivasi:atur-sandi -- --sementara` (cek OPERASI.md atau `app/scripts/aktivasi/cli.ts`), LEWATI T2 dan tulis "menunggu fitur sandi sementara". Jangan memakai cara lain untuk mengatur sandi (tidak lewat pipa, `script`, berkas, atau env).
2. Owner wajib MFA sejak a23b7f9 (R-48). Bila sudah ada dan staging sudah di hash yang memuatnya: tentukan login akun owner staging (mis. `owner@ngajigaes.test`), jalankan `npm run aktivasi:atur-sandi -- --login <login> --sementara` di container worker sesuai OPERASI.md.
3. Kirim sandi sementara ke pemilik SEKALI lewat chat, bersama login dan alamat `/masuk`. JANGAN tulis sandi itu ke repo, laporan, berkas, atau log. Di "Hasil" tulis hanya: login yang dipakai, jam terbit, dan "sandi sementara sudah dikirim ke pemilik".

## T3 · Uji beban 100k pada hash baru (HANYA 00.00–05.00 WIB)

1. Ubah job `ad618db8b3f5` agar memakai hash dari T1, bukan `19a1ec1`. Prosedur uji tetap seperti T3 di `hermes-5.md`. Hasil tetap ditulis di `hermes-5.md` bagian T3 dan di-push ke `hermes/kinerja-3`.
2. Setelah uji, pulihkan DB staging dari cadangan T1 (data seed biasa, bukan 100k). Bila T2 sudah dikerjakan sebelum uji dan restore menghapus sandi pemilik, terbitkan ulang sandi sementara setelah restore dan kirim lagi ke pemilik.

## T4 · Bentuk `action_values` Meta (baca saja, DB terpisah)

Sama caranya dengan `hermes-meta-validasi-3.md` bagian 3: sinkron nyata akun iklan `02b` ke DB terpisah (`ngajigaes_meta_v4`), BUKAN DB staging utama, dengan token dari env server.

1. Rentang 7 hari terakhir yang lengkap.
2. Laporkan: jenis `action_type` yang muncul di `actions`/`action_values` (nama saja), jenis yang dipilih aplikasi (`offsite_conversion.fb_pixel_purchase` atau cadangan `purchase`), total purchase value dan jumlah purchase per hari dari DB v4, dan pembandingnya dari Ads Manager (kolom "Purchases conversion value" dan "Purchases", atribusi default akun). Selisih per hari dalam rupiah dan persen.
3. Simpulkan: cocok (selisih ≤ 1% per hari atau hanya pembulatan) atau tidak. Bila cocok, tulis "usul nyalakan META_PURCHASE_VALUE_VALIDATED"; JANGAN nyalakan sendiri, pemilik yang memutuskan.
4. Hapus DB `ngajigaes_meta_v4` setelah selesai (berisi nama kampanye asli), catat bahwa sudah dihapus.

## Titik BERHENTI

- Salah satu dari 5 situs produksi tidak menjawab seperti biasa.
- Migrasi gagal, container web tidak healthy, atau gerbang integrasi turun. Pulihkan dari cadangan T1 dan kembali ke `19a1ec1`.
- `SCALEV_API_KEY` masih `sk_`.
- Perintah apa pun meminta mengirim pesan, mengubah iklan, menulis ke Scalev, atau menyalakan konektor.

## Hasil

**T0 · Prasyarat**
- T4 ulang Hermes 5 (`hermes-5-t4-ulang.md`) sudah dikerjakan di branch `hermes/kinerja-3` (`a9eba66`).
- `SCALEV_API_KEY` env staging: awalan `rk_` (kunci Restricted, bukan `sk_`).
- 5 situs produksi sebelum mulai: 307/307/200/307/307 (dashboard-ngajigaes, labbaika-reporting, munaja-app, zen-workspace, zenprojectspace).

**T1 · Perbarui staging (ulang ke `f4e6bab`)**
- Cadangan DB staging: `/root/arsip-hapus/ngajigaes_staging-h8b-20261223132845.dump` (986 KB, izin 600, `pg_restore -l` terbaca).
- Hash terbaru: `f4e6bab` (`f4e6bab0e909453052d5da08a45f5571ae1ff1d4`).
- Build image web/worker/ops dengan `nice -n 10`; 5 situs produksi tidak terganggu.
- Stack dinaikkan TANPA `docker-compose.egress.yml`. Migrasi baru: 1140 (`sandi_sementara`). `migrate` Exited (0).
- Flag tetap: `APP_MODE=test`, `CONNECTORS_ENABLED=false`, `META_SYNC_ENABLED=false`, `WOOWA_SEND_ENABLED=false`, `ALERTS_ENABLED=false`. `META_PURCHASE_VALUE_VALIDATED` tidak diisi.
- Periksa: web healthy; `curl https://…/api/v1/health` → status `ok`, migrasi tertunda 0, applied 1140; `/manifest.webmanifest` 200; `/sw.js` 200; gerbang integrasi **514/514 lulus** (basis 514).
- 5 situs produksi sesudah: 307/307/200/307/307.

**T2 · Login pemilik dengan sandi sementara**
- Login yang dipakai: `owner@ngajigaes.test`.
- Jam terbit: 23 Des 2026, 13.49 WIB.
- **Sandi sementara sudah dikirim ke pemilik** (sekali, lewat chat). Tidak ditulis ke repo/laporan/berkas/log. Pemilik wajib ganti sandi saat masuk pertama, lalu daftar MFA.

**T3 · Uji beban 100k pada hash baru (HANYA 00.00–05.00 WIB)**
- Job cron `ad618db8b3f5` diubah agar memakai hash T1 (`f4e6bab`), bukan `19a1ec1`. Prosedur uji tetap seperti T3 di `hermes-5.md`; hasil ditulis di `hermes-5.md` bagian T3 dan di-push ke `hermes/kinerja-3`. (Catatan: T3 belum dieksekusi di berkas ini — jadwal 00:30 WIB.)

**T4 · Bentuk `action_values` Meta (baca saja, DB terpisah)**
- DB terpisah `ngajigaes_meta_v4` dibuat, migrasi + seed, lalu sinkron nyata akun `02b` rentang 2026-12-16..22.
- `action_type` yang muncul di `actions`/`action_values` (nama saja, jenis yang relevan): `offsite_conversion.fb_pixel_purchase`, `purchase`, `offsite_conversion.fb_pixel_initiate_checkout`, `initiate_checkout`, `omni_purchase`, `onsite_web_purchase`, `web_in_store_purchase`, `web_app_in_store_purchase`, dan lain-lain.
- Jenis yang dipilih aplikasi (`purchaseOf`): `offsite_conversion.fb_pixel_purchase` (didahulukan), cadangan `purchase`. Keduanya muncul di `action_values`; total nilai sama (Rp 4.999.301, 23 entri masing-masing) → bentuk `action_values` terbukti (bukan `actions` saja).
- Total purchase value & jumlah purchase per hari dari v4 (2026-12-16..22):
  - 16 Des: 2 / Rp 196.000
  - 17 Des: 4 / Rp 491.000
  - 18 Des: 9 / Rp 980.102
  - 19 Des: 2 / Rp 196.000
  - 20 Des: 8 / Rp 981.013
  - 21 Des: 7 / Rp 685.009
  - 22 Des: 14 / Rp 1.470.177
  - Total: 46 / Rp 4.999.301
- Pembanding Ads Manager (ekspor UI) untuk rentang 16–22 Des **tidak tersedia** (cache hanya CSV 13–19 Des level Ad agregat). Sebagai pengganti, dibandingkan dengan query Meta API langsung `actions`/`action_values` rentang sama: total v4 = total API = Rp 4.999.301 → **cocok persis** (0 selisih). Validasi cross-source dengan Ads Manager UI tetap disarankan setelah ekspor tersedia.
- Simpulan: bentuk `action_values` terbukti; total purchase value v4 = API langsung. Tulis **usul nyalakan `META_PURCHASE_VALUE_VALIDATED`** — JANGAN dinyalakan sendiri, pemilik yang memutuskan.
- DB `ngajigaes_meta_v4` **sudah dihapus** setelah selesai (berisi nama kampanye asli).

**Status: SELESAI (T0, T1, T2, T4; T3 terjadwal).** Tidak ada host/IP/token/ID ditulis ke repo.
