# Agen Z · Performa ringkasan saat ada tulisan

Branch `agen/performa-tulis` dari `c1b90b7`. Lokal, data simulasi 100.000 order, tanpa deploy atau API luar. Tanpa migrasi (1070–1079 tidak dipakai).

**Angka di bawah bukan angka VPS.** Mesin ini 4 vCPU / 16 GB, PostgreSQL 16 satu mesin dengan aplikasi, `fsync=off`, tanpa proksi TLS. Uji ulang di VPS jam sepi tetap wajib.

## Hasil

Kode lama = `main-g5fjx8` 8626ecb, kode baru = cabang ini sesudah digabung dengannya. 3 run berselang-seling per sisi, `NG_RATE_FACTOR=1000`; p50/p95/maks adalah median 3 run.

| Skenario (10 pengguna kecuali disebut) | sebelum p50 / p95 / maks ms | sesudah p50 / p95 / maks ms | p95 sesudah, tiap run | galat |
|---|---|---|---|---|
| ringkasan, 1 pengguna (dasar) | 57 / **68** / 71 | 48 / **65** / 66 | 65, 63, 65 | 0 |
| ringkasan | 223 / **268** / 307 | 173 / **246** / 289 | 246, 213, 250 | 0 |
| campuran | 223 / **310** / 371 | 176 / **265** / 340 | 265, 267, 243 | 0 |
| ringkasan + tulisan tiap 500 ms | 1123 / **2729** / 3584 | 791 / **1303** / 1592 | 1000, 1392, 1303 | 0 |
| campuran + tulisan tiap 500 ms | 1315 / **2720** / 4524 | 1015 / **1618** / 1965 | 1495, 1681, 1618 | 0 |
| ringkasan + tulisan tiap 100 ms | 4902 / **8264** / 10607 | 1357 / **2031** / 2534 | 2031, 2067, 1978 | 0 |
| campuran + tulisan tiap 100 ms | 4364 / **9316** / 12372 | 1404 / **2218** / 2570 | 2218, 1992, 2313 | 0 |

Berkas mentah: `eksekusi/bukti-perf/ringkasan-100k-agenZ-{before,after}{1,2,3}.json`.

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

- Target p95 ≤ 1.500 ms saat tulisan tiap 0,5 dtk: `/overview` tercapai di 3 run (1.000–1.392 ms). Campuran 5 endpoint belum konsisten (1.495–1.681 ms).
- Tulisan tiap 0,1 dtk: p95 ±2 dtk, di atas target.
- Yang diukur hanya ubah status order lewat SQL. Order baru dari webhook melewati jalur muat penuh yang sama, tetapi tidak diukur di bawah beban.
- Setiap perubahan masih memuat 100.000 order. Bila target tulisan lebih rapat diperlukan: muat hanya order yang berubah (perlu catatan perubahan lewat trigger, migrasi 1070). Tidak dikerjakan karena menambah jalur yang bisa membuat angka basi.
- Sidik jari menyertakan revisi outbox, jadi kejadian yang tidak menyentuh order (target, alur, kontak) juga memicu muat ulang. Sudah begitu sebelum perubahan ini.
