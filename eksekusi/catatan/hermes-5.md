# Hermes 5 · Ulang uji beban setelah perbaikan performa + cek agregat + katalog Scalev baca saja

Disiapkan 23 Des 2026 dini hari oleh orchestrator. Kerjakan dari branch baru `hermes/kinerja-3` yang dibuat dari `origin/main-g5fjx8` terbaru (minimal `800bd64`). Laporan ditulis di file ini (bagian "Hasil") lalu di-push ke branch itu. Jangan push ke `main-g5fjx8` atau `main`.

## Batas yang tetap berlaku

- Hanya stack `ngajigaes-staging`. Lima situs produksi di VPS tidak boleh terganggu. Cek kelimanya sebelum dan sesudah setiap tugas.
- Uji beban hanya di jendela sepi 00.00–05.00 WIB.
- Tidak ada pesan nyata, tidak ada perubahan iklan, tidak ada perubahan DNS, tidak ada deploy ke produksi.
- Kunci dan token tidak pernah ditulis di repo, chat, log atau laporan. Simpan sebagai rahasia server sesuai OPERASI.md.
- Tidak ada ID akun, nama pelanggan, nomor telepon, IP publik atau domain produksi di commit.

## T1 · Cek apakah agregat harian dibangun di staging (boleh kapan saja, baca saja)

Latar: uji beban T3 kemarin (commit `67f43db`) memberi p95 10.217 ms untuk 10 pengguna. Menurut Agen Z, kueri lambat yang muncul di EXPLAIN (omzet dan HPP per produk) adalah jalur mentah yang seharusnya jarang jalan bila agregat harian siap. Dugaan: agregat di staging gagal dibangun.

1. Cari di log container app dan worker staging: `[agregat] pembangunan gagal` dan galat lain berawalan `[agregat]`. Catat jumlah dan contoh pesan (tanpa data pribadi).
2. Hitung isi tabel agregat: `select count(*), min(day), max(day) from agg_days;` dan tabel `agg_*` lain yang ada.
3. Periksa hak peran DB aplikasi pada tabel `agg_*` (`\dp agg_*`): apakah peran aplikasi boleh INSERT/UPDATE/DELETE.
4. Periksa `statement_timeout` peran DB aplikasi (`select rolname, rolconfig from pg_roles where rolname = '<peran app>';`). Agen V mencatatnya sebagai prasyarat.
5. Simpulkan: agregat siap atau tidak, dan penyebabnya bila tidak. Jangan ubah hak atau data dulu. Bila penyebabnya jelas dan perbaikannya hanya hak peran staging, tulis usulan perintahnya di laporan; orchestrator yang menyetujui.

## T2 · Perbarui staging ke main terbaru (boleh kapan saja)

1. `git fetch && git checkout <hash main-g5fjx8 terbaru>`; catat hash.
2. Jalankan migrasi di DB staging sesuai OPERASI.md (migrasi baru sejak uji lalu: 1030 WooWa, 1050 katalog, 1080 WooWa siap kirim). Cadangkan DB staging dulu (`pg_dump -Fc`, izin 600) dan catat ukurannya.
3. Bangun ulang dan jalankan stack staging. Pastikan `APP_MODE=test`, `CONNECTORS_ENABLED` mati, `WOOWA_SEND_ENABLED` mati.
4. Gerbang integrasi staging harus lulus. Catat angkanya.
5. Lima situs produksi dicek sebelum dan sesudah.

## T3 · Ulang uji beban 100k (HANYA 00.00–05.00 WIB)

Prosedur sama dengan T3 Hermes 4, di hash dari T2:

1. Seed `PERF_ORDERS=100000`, tuning PG sama seperti kemarin (`shared_buffers=768MB`, `work_mem=8MB`, batas CPU/RAM via `deploy/docker-compose.vps-override.yml`).
2. Pastikan agregat sudah dibangun sebelum mengukur (lihat T1). Bila tidak bisa dibangun, ukur tetap dan tulis jelas "agregat tidak siap".
3. `perf:run` skenario: ringkasan 1 pengguna, ringkasan 10, campuran 10, dan bila tersedia di `scripts/perf-run.ts` skenario dengan tulisan tiap 500 ms.
4. Tabel p50/p95/p99/maks/galat per skenario, CPU/RAM maksimum per container, host RAM.
5. EXPLAIN (ANALYZE, BUFFERS) tiga kueri terlama (data sintetis saja).
6. Sasaran VPS: p95 ≤ 3.000 ms untuk 10 pengguna. Pembanding: kemarin 10.217 ms (ringkasan 10) dan 8.026 ms (campuran 10).
7. Pulihkan app ke DB staging setelah uji, cek lima situs produksi.

## T4 · Katalog Scalev baca saja (HANYA bila pemilik sudah menyiapkan token baca Scalev)

Perlu token Scalev dengan izin `product:list` dan `product:read` saja, disimpan pemilik sebagai rahasia server (`SCALEV_API_KEY`, opsional `SCALEV_STORE_ID`). Bila belum ada, tulis "menunggu token" dan lewati.

1. `npm run katalog:scalev -- --sumber=scalev` dari folder `app/` dengan env staging. Perintah ini baca saja dan menolak `--terapkan` di luar live.
2. Catat: jumlah produk/varian, rencana tambah/ubah/hilang (jumlah saja, nama produk boleh), dan baris "ID varian di order: X dari Y ada di katalog".
3. Catat bila gagal: bentuk respons yang dicetak (kunci + tipe), tanpa isi data pribadi.
4. Catatan: order sintetis dari seed ikut terhitung di angka kecocokan varian. Bila bisa, jalankan juga sebelum seed perf atau sebutkan berapa order sintetis yang ada.

## Titik BERHENTI (lapor ke pemilik, jangan lanjut)

- Salah satu dari lima situs produksi tidak menjawab seperti biasa.
- Migrasi staging gagal atau gerbang integrasi turun.
- Perintah apa pun meminta mengirim pesan, mengubah iklan, atau menulis ke Scalev.

## Hasil

(Diisi Hermes.)
