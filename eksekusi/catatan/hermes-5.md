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

Hash uji: `19a1ec108432e91dacc015d31c14bf7d84a65ff5` (T1/T2/T4; origin/main-g5fjx8 terbaru saat dikerjakan). T3 diulang di `f4e6bab0e909453052d5da08a45f5571ae1ff1d4` (Hermes 8 T1) sesuai PIN terbaru — `19a1ec1` dan `14052e9` tidak diuji lagi.

### T1 · Agregat harian — TIDAK SIAP (penyebab ditemukan: migrasi belum diterapkan)

- Log `[agregat]` di app + 3 worker: **0 baris** (tidak ada pesan gagal maupun sukses pembangunan).
- Tabel `agg_*`: **tidak ada sama sekali** sebelum T2. DB staging hanya sampai migrasi 0960; `0970_agregat_harian.sql` dan `0971_urutan_kunci_agregat.sql` **belum diterapkan**.
- `statement_timeout` peran aplikasi (`ngajigaes`): `0` (default, tidak diset). `rolconfig` kosong.
- Kesimpulan: agregat gagal tersedia karena **skema agregat tidak pernah dibuat** (migrasi 0970/0971 belum jalan), bukan karena hak peran. Jatuh ke jalur mentah → kueri omzet/HPP lambat (p95 10.217 ms kemarin).
- Perbaikan tidak butuh ubah hak: cukup migrasi (dikerjakan di T2). Agregat dibangun lazy saat `ensureAggregates` dipanggil.

### T2 · Perbarui staging + migrasi — SELESAI

- Backup DB staging sebelum rilis: `pg_dump -Fc` sukses, **933.749 byte**, izin 600, `pg_restore -l` terbaca (755 TOC entries), di `/root/arsip-hapus/`.
- Checkout `67f43db` → `19a1ec1`. Migrasi diterapkan: **9 baru** (0970, 0971, 0990, 1000, 1030, 1050, 1080, 1090, 1091), 34 sudah ada. `db:migrate` keluar 0.
- Tabel `agg_*` kini ada (agg_days, agg_sales_daily, agg_missing_daily, agg_cost_gen), pemilik `ngajigaes` (superuser, hak tulis penuh).
- Build ulang image web/worker/ops sukses. Stack naik: db healthy, app healthy, 3 worker running.
- Flag aman: `APP_MODE=test`, `CONNECTORS_ENABLED=false`, `WOOWA_SEND_ENABLED=false`, `META_SYNC_ENABLED=false`, `ALERTS_ENABLED=false`.
- Gerbang integrasi: **466/466 lulus** (46 file). Perlu `npm ci` (dep `yaml` baru) + migrasi+seed `ngajigaes_test` dulu.
- 5 situs produksi: **307 sebelum dan sesudah** (tidak terganggu).

### T3 · Uji beban 100k — SELESAI (hash `f4e6bab`, Hermes 8 T1)

Dijalankan 24 Des 2026 00.32–00.43 WIB via `scripts/t3-beban-vps-h5.sh` (PIN `f4e6bab`). Agregat siap, sasaran p95 ≤ 3.000 ms untuk 10 pengguna **LULUS**.

- **Hash PIN:** `f4e6bab0e909453052d5da08a45f5571ae1ff1d4` cocok. `19a1ec1`/`14052e9` tidak diuji.
- **Seed:** `PERF_ORDERS=100000` → **100.040 order** (order awal 995 + 99.005), **61.392 credit**, lama 209 dtk.
- **Agregat:** `agg_days` = **40 baris** setelah trigger (endpoint ringkasan dipanggil 2×). **SIAP** — beda dari T1 (skema agregat belum ada karena migrasi 0970/0971 belum jalan). Jalur omzet/HPP mentah kini tidak lagi dipakai.
- **5 situs produksi:** **307 sebelum dan sesudah** uji (tidak terganggu).
- **Pulihkan:** app dikembalikan ke `ngajigaes_staging` (DATABASE_URL `postgres://…@db:5432/ngajigaes_staging`), healthy.

Tabel hasil (skenario `ringkasan` 1/10, `campuran` 10, + `tulisan tiap 500 ms`):

| skenario | pengguna | permintaan | p50 | p95 | p99 | maks | galat | rps |
|---|---|---|---|---|---|---|---|---|
| ringkasan, 1 pengguna (dasar) | 1 | 30 | 224 | 297 | 316 | 316 | 0 | 4.3 |
| ringkasan | 10 | 300 | 724 | 1009 | 1120 | 1300 | 0 | 13.3 |
| campuran | 10 | 300 | 675 | 1033 | 1164 | 1392 | 0 | 14.5 |
| ringkasan + tulisan tiap 500 ms | 10 | 300 | 5809 | 7456 | 7996 | 8988 | 0 | 1.8 |
| campuran + tulisan tiap 500 ms | 10 | 300 | 5630 | 7847 | 8523 | 10140 | 0 | 1.8 |

- **Sasaran p95 ≤ 3.000 ms untuk 10 pengguna:** **LULUS** (`ringkasan` p95 1009, `campuran` p95 1033).
- **Pembanding kemarin (hash `67f43db`):** ringkasan 10 = **10.217 → 1.009 ms** (~10×), campuran 10 = **8.026 → 1.033 ms** (~7,8×). Perbaikan dari agregat harian (T1/T2) terbukti.
- **Skenario tulisan 500 ms** (`PERF_WRITE_MS=500`, 321/320 tulisan): p95 7.456/7.847 ms — kelas beban tulis, bukan sasaran baca; belum ada pembanding sebelumnya.
- **CPU/RAM maks selama uji:** app CPU 166,9% (rata 105,1%), RAM 357,7 MiB; db CPU 487,6% (rata 151,4%), RAM 369,4 MiB. Host RAM maks 5.061 MB dari 11.960 MB (~42%).
- **Kueri lambat (> 2.000 ms, `log_min_duration_statement`):** 20 baris, didominasi proses seed (truncate/insert massal/`COMMIT` 116 dtk/`analyze`). Kueri baca mentah omzet/HPP `with ord as` (dari 22 Des) **tidak muncul lagi** di jendela uji — agregat terpakai.

Bukti mentah: `/root/.hermes/logs/t3-beban-h5/run-20261224-003253/` (`perf-run.out`, `stats-samples.txt`, `slow-queries.txt`, `hash.txt`).

### T4 · Katalog Scalev — SELESAI (baca saja, tanpa token gagal; dengan store_id berhasil)

- **Pola `external_id` toko staging:** `store-b` dan `store-demo` **tidak cocok** dengan `^([1-9][0-9]*|store_[A-Za-z0-9]+)$` (nilai sintetis, tidak dicetak).
- `katalog:scalev -- --sumber=scalev` (APP_MODE=test, baca saja): sebelumnya **400** karena tanpa `store_id`.
- Diulang dengan `SCALEV_STORE_ID=<ID toko angka dari dashboard Scalev>` (env sementara, tidak disimpan ke repo) + `--toko store-demo`: **berhasil, tidak ada yang ditulis.**
  - `store-demo (store_id: <ID>)`: **14 varian** · 14 akan ditambah · 0 ubah · 0 hilang · 6 tidak cocok · 0 bentrok · 0 tanpa harga · 0 fisik.
  - Nama produk yang akan ditambah tercantum (14 item).
  - **ID varian di order: 0 dari 1 ada di katalog** (order sintetis seed tidak cocok varian nyata).
- Kesimpulan: token baca Scalev (`product:list`, `product:read`) valid; 400 sebelumnya hanya karena `store_id` belum diisi.
