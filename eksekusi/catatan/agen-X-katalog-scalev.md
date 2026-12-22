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
| Penerapan di luar live | Ditolak; hanya tes yang memakai `NG_KATALOG_FIXTURE=1` | DB staging memuat data nyata |
| Baca nyata di staging | `--sumber=scalev`, flag eksplisit + token, transaksi selalu dibatalkan | Bukti bentuk respons dan kecocokan ID varian sebelum ada instance live |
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

Di staging (`APP_MODE=test`), dengan token baca Scalev (scope `product:list`, `product:read` saja). Token tidak ditulis di Git, chat atau log. Perintah ini hanya membaca Scalev dan tidak menulis ke database.

```bash
cd app
# APP_MODE dan DATABASE_URL memakai env staging
SCALEV_API_KEY=... npm run katalog:scalev -- --sumber=scalev
# satu toko dan ID toko Scalev yang belum tersimpan di database:
SCALEV_API_KEY=... SCALEV_STORE_ID=... npm run katalog:scalev -- --sumber=scalev --toko <kode>
```

Laporkan:

1. Baris hitungan tiap toko (varian, akan ditambah, akan diubah, hilang, tidak cocok, bentrok, tanpa harga, fisik) dan nilai filter `store_id` (ada atau tanpa filter, tanpa angkanya).
2. Baris "ID varian di order: X dari Y ada di katalog". Ini bukti butir 5. Order sintetis hasil seed di database yang sama ikut terhitung; sebutkan bila ada.
3. Bila GAGAL: pesan galat lengkap dan blok "Bentuk respons" (hanya nama kunci dan tipe).

Tidak perlu `--terapkan`: ditolak di luar live, dan di live menunggu persetujuan pemilik.

## Hasil uji

Dijalankan setelah gabung `main-g5fjx8` f7e1b18 (22 Des 2026, data sintetis; diulang setelah jalur --sumber=scalev).

| Perintah (di `app/`) | Hasil |
|---|---|
| `npm run lint`, `npm run typecheck`, `npm run build` | lulus |
| `npm test` | 802/802 |
| `db:up, db:reset, db:up, db:migrate, db:seed:test`, lalu `test:integration` | 441/441 |
| e2e demo | 167 lulus, 7 skip |
| e2e P4 | 10/10 |
| Tombol sinkron di `APP_MODE=test` lewat HTTP (sebelum ganti teks pesan) | 409 `CONNECTOR_DISABLED` |
| `--sumber=scalev` | diuji dengan klien tiruan; belum pernah terhadap Scalev nyata |
| Tombol sinkron di browser mode demo, 1440 dan 390 (sebelum gabung f7e1b18) | tampil, ringkasan benar, tanpa scroll horizontal atau galat halaman |
