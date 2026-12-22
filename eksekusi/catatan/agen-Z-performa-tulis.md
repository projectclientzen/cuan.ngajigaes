# Agen Z · Performa ringkasan saat ada tulisan

Branch `agen/performa-tulis` dari `c1b90b7`. Lokal, data simulasi 100.000 order, tanpa deploy atau API luar. Tanpa migrasi (1070–1079 tidak dipakai).

**Angka di bawah bukan angka VPS.** Mesin ini 4 vCPU / 16 GB, PostgreSQL 16 satu mesin dengan aplikasi, `fsync=off`, tanpa proksi TLS. Uji ulang di VPS jam sepi tetap wajib.

## Hasil

Pengukuran akhir (3 run kode lama, 3 run kode baru) masih berjalan; tabel menyusul.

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

## Kesetaraan

- Server kode lama (`c1b90b7`) dan baru pada DB 100.000 order yang sama: 2.352 permintaan, 8 sesi (7 pengguna seed + owner di store-b), 3 putaran (data seed; sesudah refund/HPP/SKU/draft; sesudah order dan kontak baru serta ubah status). **0 beda.** Yang disamarkan hanya `as_of` jam dinding (UTC) pada tugas, peringatan, broadcast, dan `request_id`. Ringkasan: `eksekusi/bukti-perf/ringkasan-100k-agenZ-setara.json`.
- `scripts/perf-setara.ts`: agregat = kueri mentah.
- Tes baru: `tests/unit/fresh-flight.test.ts`, `tests/integration/cache-order-segar.test.ts`.

## Batas yang tersisa

- Batas pada tulisan tiap 0,1 dtk dan skenario campuran dicatat bersama tabel akhir.

- Yang diukur hanya ubah status order lewat SQL. Order baru dari webhook melewati jalur muat penuh yang sama, tetapi tidak diukur di bawah beban.
- Setiap perubahan masih memuat 100.000 order. Bila target tulisan lebih rapat diperlukan: muat hanya order yang berubah (perlu catatan perubahan lewat trigger, migrasi 1070). Tidak dikerjakan karena menambah jalur yang bisa membuat angka basi.
- Sidik jari menyertakan revisi outbox, jadi kejadian yang tidak menyentuh order (target, alur, kontak) juga memicu muat ulang. Sudah begitu sebelum perubahan ini.
