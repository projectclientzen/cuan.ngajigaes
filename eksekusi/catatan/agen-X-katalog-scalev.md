# Agen X · Katalog produk dari Scalev

Permintaan pemilik (22 Des 2026): "Untuk produk nanti pake yang aku udah setup di scalev". Branch `agen/katalog-scalev` dari `main-g5fjx8`. Migrasi 1050. Operasi: [OPERASI.md bagian 13](../OPERASI.md).

## Keputusan desain

| Hal | Keputusan | Alasan |
|---|---|---|
| Satuan produk | Satu varian Scalev = satu produk internal | Order Scalev merujuk varian; `product_map` sudah unik per varian |
| Toko kedua | Varian yang sama memakai produk yang sama | Produk bersifat global |
| Pemilik nama dan harga | Scalev | Permintaan pemilik; tidak diketik ulang |
| Data internal | HPP, checklist, atribut, PIC, status jual tidak disentuh | Scalev tidak memilikinya |
| Varian hilang | `missing_at`, tidak dihapus | Order historis |
| Pemetaan manual lama | Diambil alih bila ID varian cocok; bila tidak, hanya dihitung | Jangan menandai salah |
| Dry-run | Transaksi yang dibatalkan | Angka pratinjau sama dengan penerapan |
| Katalog kosong | Galat | Lebih mungkin salah toko daripada katalog benar-benar kosong |
| Job harian | Hanya bila konektor menyala | Staging tidak terisi fixture tanpa diminta |
| Penerapan di luar live | Ditolak kecuali `NG_KATALOG_FIXTURE=1` (hanya tes) | QC: DB staging memuat data nyata, tidak boleh dicampur fixture |
| Item `physical` | Tetap diimpor, dihitung sebagai peringatan | Pemilik bilang semua digital; label di Scalev bisa salah |

Juga diubah di luar wilayah sendiri: `server/rate-limit.ts` (berkas Agen Y), `products/sync` masuk kelas impor sesuai pesan orchestrator.

## Butuh bukti nyata (belum diuji ke Scalev)

1. Bentuk JSON daftar dan detail produk; apakah daftar memuat `variants`.
2. Nama parameter kursor (`next_cursor`) dan filter `store_id`.
3. Format ID toko Scalev dibanding `stores.external_id`.
4. Nama bidang harga varian.
5. ID varian katalog sama dengan `orderlines[].variant` pada order. Bila berbeda, order tidak akan terhubung ke produk.

## Pemilih produk siaran

`server/woowa/pg.ts` `listProducts` memakai `server/scalev/picker.ts` dan hanya menawarkan produk yang terpetakan di toko itu (disetujui orchestrator setelah Agen W selesai).

## Tugas Hermes

Di staging, dengan token baca Scalev (scope `product:list`, `product:read` saja). Token tidak ditulis di Git, chat atau log.

```bash
cd app
APP_MODE=live CONNECTORS_ENABLED=true SCALEV_API_KEY=... SCALEV_STORE_ID=... npm run katalog:scalev -- --bentuk
```

Mode `--bentuk` tanpa `--terapkan` hanya membaca Scalev dan tidak membuka database. Laporkan:

1. Jumlah produk, varian, varian tanpa harga, tanpa jenis, dan daftar `item_type`.
2. Blok "Bentuk respons" (hanya nama kunci dan tipe).
3. Pesan galat lengkap bila ditolak.
4. Apakah satu ID varian dari order nyata ada di katalog (jawab ya atau tidak, tanpa ID).

Jangan pakai dry-run di staging `APP_MODE=test` sebagai bukti: yang dihitung katalog sintetis. Hitungan terhadap database (`npm run katalog:scalev` tanpa `--terapkan`) baru bermakna di `APP_MODE=live` dengan koneksi Scalev live toko terpasang. `--terapkan` menunggu persetujuan pemilik.

## Hasil uji

Dijalankan setelah gabung `main-g5fjx8` f7e1b18 (22 Des 2026, data sintetis; diulang setelah perbaikan QC).

| Perintah (di `app/`) | Hasil |
|---|---|
| `npm run lint`, `npm run typecheck`, `npm run build` | lulus |
| `npm test` | 802/802 |
| `db:up, db:reset, db:up, db:migrate, db:seed:test`, lalu `test:integration` | 439/439 |
| e2e demo | 167 lulus, 7 skip |
| e2e P4 | 10/10 |
| Tombol sinkron di `APP_MODE=test` lewat HTTP | 409 `CONNECTOR_DISABLED` dengan pesan staging |
| Tombol sinkron di browser mode demo, 1440 dan 390 (sebelum gabung f7e1b18) | tampil, ringkasan benar, tanpa scroll horizontal atau galat halaman |
