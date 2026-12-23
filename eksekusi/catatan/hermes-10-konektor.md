# Hermes 10 · Nyalakan Scalev lalu Meta di produksi (data asli masuk)

Untuk Hermes di VPS. Dasar: `deploy/README-produksi.md` bagian 8 (konektor) dan 9 (gerbang keamanan live, Agen AN, putusan KESIAPAN butir 11: LAYAK DENGAN SYARAT). Ikuti runbook itu; berkas ini menambah urutan, izin dan laporan.

Laporan di bagian "Hasil" berkas ini, push ke branch baru `hermes/konektor-1`, jangan merge. Jangan tulis nama host, IP, email, token, rahasia, ID toko, ID akun iklan atau data pelanggan ke repo. Angka omzet dan belanja boleh dilaporkan sebagai total.

Izin pemilik: teks tempel yang memintamu mengerjakan Hermes 10 adalah izin tertulis untuk langkah 8a (Scalev) dan 8b (Meta). WooWa TETAP mati.

## T0 · Prasyarat (satu gagal = BERHENTI dan lapor)

1. Hermes 9 selesai: produksi naik di subdomain pemilik, pemilik sudah masuk dan MFA terdaftar, backup + restore lulus.
2. Produksi memakai commit minimal yang memuat berkas ini (peran DB, Agen AL; Pengaturan > Integrasi, Agen AM; perbaikan Agen AN). Bila produksi masih di commit lebih lama: backup dulu, naikkan ke commit ini mengikuti README-produksi "Rilis dan mundur versi aplikasi" (dan "Pasang peran DB pada produksi yang SUDAH berjalan" bila peran belum ada).
3. Server block nginx produksi sudah memuat batas laju masuk (gerbang butir 9). Bila belum: "Butir 9, pasang ulang".
4. Gerbang bagian 9 butir 1–18 ("Sebelum menyalakan") lulus semua. Tulis hasil tiap butir di "Hasil".
5. `cek5` sebelum mulai.

## T1 · Scalev (README-produksi 8a)

Urutan khusus untuk rahasia webhook, karena Scalev baru memberi signing secret setelah endpoint disimpan:

1. Backup manual dulu.
2. Isi `SCALEV_API_KEY` (harus awalan `rk_`; `sk_` = BERHENTI) dan `CONNECTORS_ENABLED=true` di `env.production`, lalu `$EG up -d`. Selama rahasia webhook belum ada, webhook dibalas 503 dan Scalev mengulang: tidak ada event hilang.
3. Minta pemilik membuka dashboard Scalev, menyimpan webhook ke `https://<subdomain>/api/webhooks/orderscalev`, lalu mengirim signing secret yang ditampilkan Scalev **langsung kepadamu** (bukan ke sesi Claude atau repo).
4. Isi `SCALEV_WEBHOOK_SIGNING_SECRET`, `$EG up -d`. Pemilik mengirim event uji dari Scalev: harus 200.
5. Minta pemilik mengisi **Pengaturan > Integrasi > Koneksi Scalev**: ID toko Scalev (yang terbukti di T4 ulang Hermes 5), `env:SCALEV_WEBHOOK_SIGNING_SECRET`, `env:SCALEV_API_KEY`, aktif. Kedua baris "di server" harus **Ada**. Hanya satu koneksi Scalev aktif (R-58).
6. Pemilik menekan **Tarik ulang** 90 hari. Pantau `sync_runs` sampai selesai; catat lama run, jumlah order, gagal 0. Pantau beban host dan `cek5` selama tarik ulang.
7. Bukti (8a langkah 6): omzet dan jumlah order 7 hari terakhir sama dengan laporan Scalev (minta pemilik mencocokkan di dashboard Scalev); satu order tes lunas tampil ≤ 10 detik; `signature_valid = t` pada event asli. Semua event asli `signature_valid = f` atau 401 = skema tanda tangan belum cocok: mundur (8a langkah 7) dan lapor.
8. Gerbang "Sesudah" butir 19–23 untuk Scalev.

## T2 · Meta (README-produksi 8b, hanya setelah T1 lulus)

1. Backup manual dulu.
2. Isi `META_ACCESS_TOKEN` (token `ads_read` yang dipakai saat validasi Meta), `META_GRAPH_VERSION`, `META_AD_ACCOUNT_IDS`, `META_SYNC_ENABLED=true`, `$EG up -d`. `META_PURCHASE_VALUE_VALIDATED=true` tetap.
3. Baca identitas akun (8b langkah 2): mata uang `IDR`.
4. Minta pemilik mengisi panel **Akun iklan Meta** (`act_<angka>`), simpan.
5. Bukti: `sync_runs` `succeeded`; belanja 7 hari dan purchase value sama dengan Ads Manager (minta pemilik mencocokkan); rekonsiliasi di aplikasi "cocok". Beda = `META_PURCHASE_VALUE_VALIDATED=false`, lapor.
6. Gerbang "Sesudah" butir 19 dan 23 untuk Meta.

## T3 · Penutup

- `cek5` terakhir. Backup manual setelah data masuk, lalu pastikan backup harian 02.00 WIB dan rekonsiliasi 02.30 WIB terjadwal (jangan bertabrakan dengan uji beban; uji beban tidak boleh menyentuh produksi).
- Minta pemilik membuka ringkasan di HP dan desktop: angka hari ini dan 7 hari tampil, tanpa pita "data tertunda" yang tidak wajar.
- Catat di "Hasil": hash, butir gerbang 1–23, lama tarik ulang 90 hari, total order dan omzet 7 hari (aplikasi vs Scalev), belanja 7 hari (aplikasi vs Ads Manager), beban host saat tarik ulang, apa yang dilewati.

## Hasil

(diisi Hermes)
