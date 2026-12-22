# Agen Z · Performa ringkasan saat ada tulisan

Branch `agen/performa-tulis` dari `c1b90b7`. Lokal, data simulasi 100.000 order, tanpa deploy atau API luar. Tanpa migrasi (1070–1079 tidak dipakai).

**Angka di bawah bukan angka VPS.** Mesin ini 4 vCPU / 16 GB, PostgreSQL 16 satu mesin dengan aplikasi, `fsync=off`, tanpa proksi TLS. Uji ulang di VPS jam sepi tetap wajib.

## Hasil

Kode lama = `main-g5fjx8` 1ce7404, kode baru = cabang ini (tahap 1 dan 2) sesudah digabung dengannya. 3 run berselang-seling per sisi, `NG_RATE_FACTOR=1000`; p50/p95/maks adalah median 3 run.

| Skenario (10 pengguna kecuali disebut) | sebelum p50 / p95 / maks ms | sesudah p50 / p95 / maks ms | p95 sesudah, tiap run | galat |
|---|---|---|---|---|
| ringkasan, 1 pengguna (dasar) | 62 / **73** / 76 | 56 / **74** / 76 | 66, 74, 78 | 0 |
| ringkasan | 254 / **307** / 362 | 208 / **256** / 291 | 246, 265, 256 | 0 |
| campuran | 247 / **342** / 449 | 185 / **265** / 321 | 265, 306, 264 | 0 |
| ringkasan + tulisan tiap 500 ms | 1162 / **2510** / 3426 | 916 / **1484** / 1855 | 1484, 1451, 1746 | 0 |
| campuran + tulisan tiap 500 ms | 1418 / **3609** / 5037 | 1192 / **1888** / 2081 | 1924, 1888, 1660 | 0 |
| ringkasan + tulisan tiap 100 ms | 6240 / **10099** / 12722 | 1433 / **2099** / 2460 | 2109, 2074, 2099 | 0 |
| campuran + tulisan tiap 100 ms | 5525 / **11112** / 13983 | 1464 / **2109** / 2497 | 2061, 2197, 2109 | 0 |

Berkas mentah: `eksekusi/bukti-perf/ringkasan-100k-agenZ-{before,after}{1,2,3}.json`.

A/B tahap 1 (ba72707) vs tahap 2, tulisan tiap 500 ms, 3 run berselang-seling (`ringkasan-100k-agenZ-ab-tahap{1,2}-{1,2,3}.json`), p95 ms:

| Skenario | tahap 1 | tahap 2 |
|---|---|---|
| ringkasan | 1493, 1172, 1629 (median 1493) | 1587, 1541, 1519 (median 1541) |
| campuran | 1685, 1719, 1880 (median 1719) | 1666, 1674, 1990 (median 1674) |

Tidak ada beda yang terlihat: tahap 2 tidak mengubah p95 saat agregat berjalan normal. Selisih antar run sampai ±450 ms.

Cara mengukur ulang (dari `app/`):

```
npm run db:up && npm run perf:seed && npm run build
PERF_WRITE_MS=500,100 PERF_TAG=coba npm run perf:run
```

`PERF_WRITE_MS` mengubah satu order lunas (confirmed ↔ shipped, rentang laporan) tiap N ms selama skenario berjalan. Skrip tulisan Agen Q tidak ada di repo, jadi angkanya tidak sebanding langsung dengan 1.742 ms di catatan Agen Q; kode lama diukur ulang dengan alat yang sama.

## Penyebab

1. Setiap tulisan mengubah sidik jari cache, lalu 100.000 order dimuat ulang (±0,8 dtk, sebagian besar CPU Node). Tulisan berikutnya datang sebelum pemuatan selesai, sehingga beberapa pemuatan berjalan bersamaan dan saling memperlambat.
2. `ensureAggregates` menyerah ke kueri mentah bila tanggal dikotori lagi selama pembangunan, padahal tulisan itu datang sesudah permintaan.
3. Biaya per pemuatan: JIT PostgreSQL (±100 ms), subkueri produk per order, 61.000 baris atribusi diurai satu per satu, spread objek dan parse tanggal per baris.

## Perbaikan

- `server/repo/flight.ts` + `repo/postgres.ts`: paling banyak satu pemuatan berjalan dan satu menunggu per toko. Permintaan yang datang selagi memuat berbagi pemuatan berikutnya.
- `server/finance/aggregate.ts`: agregat dipakai bila sudah dibangun sampai generasi yang terlihat saat panggilan.
- `repo/postgres.ts`, `repo/postgres-ads.ts`, `db/pool.ts`: join untuk produk item pertama, atribusi sebagai satu JSON, `jit=off` pada pool aplikasi (termasuk worker yang memakai pool yang sama).

**Tidak ada jendela basi.** Data tiap respons tetap memuat semua commit sebelum permintaan datang, jadi tidak perlu label "data per HH:MM". Cache tetap per toko; pemotongan peran dan produk tidak diubah.

## Tahap 2: subkueri produk utama per order

Temuan Hermes di VPS (kode 67f43db): `(select product_id from order_items ... order by external_line limit 1)` dijalankan per baris order. Subkueri pada daftar order sudah hilang di tahap 1. Tahap 2 menghapus sisanya di `finance/aggregate.ts` (bangun agregat) dan `finance/pg.ts` (jalur mentah HPP dan omzet per produk): `(array_agg(i.product_id order by i.external_line))[1]` pada `group by` per order. `(order_id, external_line)` unik, jadi hasilnya sama. Tanpa migrasi.

EXPLAIN ANALYZE lokal, rentang 30 hari (lengkap: `eksekusi/bukti-perf/agenZ-explain-subquery.txt`):

| Kueri | sebelum | sesudah |
|---|---|---|
| HPP per produk (jalur mentah) | 531 ms | 196 ms |
| omzet per produk (jalur mentah) | 286 ms | 152 ms |
| bangun ulang 30 hari agregat | 554 ms | 356 ms |
| buffer dibaca per kueri | ±343.000 | ±4.000 |

Refund dan biaya per order masih memakai subkueri yang sama: jalan per baris refund/biaya (sedikit), bukan per order.

Dua kueri jalur mentah hanya jalan bila agregat tidak siap. Bila di VPS keduanya sering muncul, agregatnya yang bermasalah: cari `[agregat] pembangunan gagal` di log dan periksa hak peran DB aplikasi pada tabel `agg_*` (dugaan, belum diperiksa).

## Kesetaraan

- Server `main-g5fjx8` 1ce7404 dan cabang ini (tahap 1 dan 2) pada DB 100.000 order yang sama: 2.352 permintaan, 8 sesi (7 pengguna seed + owner di store-b), 3 putaran (data seed; sesudah refund/HPP/SKU/draft; sesudah order dan kontak baru serta ubah status). **0 beda.** Yang disamarkan hanya `as_of` jam dinding (UTC) pada tugas, peringatan, broadcast, dan `request_id`. Ringkasan: `eksekusi/bukti-perf/ringkasan-100k-agenZ-setara.json`.
- `scripts/perf-setara.ts`: agregat = kueri mentah.
- Data beban hanya punya satu item per order. Atribusi order multi-item dijaga tes di `tests/integration/agregat-setara.test.ts` (lulus dengan kode lama dan baru).
- Tes baru: `tests/unit/fresh-flight.test.ts`, `tests/integration/cache-order-segar.test.ts`.

## Batas yang tersisa

- Target p95 ≤ 1.500 ms saat tulisan tiap 0,5 dtk **belum andal**. `/overview`: 9 run dengan kode cabang ini dan tahap 1 di sesi ini berkisar 1.172–1.746 ms, median di sekitar 1.500. Campuran 5 endpoint: 1.660–1.990 ms, di atas target.
- Tulisan tiap 0,1 dtk: p95 ±2 dtk, di atas target.
- Yang diukur hanya ubah status order lewat SQL. Order baru dari webhook melewati jalur muat penuh yang sama, tetapi tidak diukur di bawah beban.
- Setiap perubahan masih memuat 100.000 order. Bila target tulisan lebih rapat diperlukan: muat hanya order yang berubah (perlu catatan perubahan lewat trigger, migrasi 1070). Tidak dikerjakan karena menambah jalur yang bisa membuat angka basi.
- Sidik jari menyertakan revisi outbox, jadi kejadian yang tidak menyentuh order (target, alur, kontak) juga memicu muat ulang. Sudah begitu sebelum perubahan ini.
