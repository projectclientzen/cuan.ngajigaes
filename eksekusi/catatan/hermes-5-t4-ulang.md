# Hermes 5 · T4 ulang (cek format ID toko Scalev)

Ditulis orchestrator 23 Des 2026. Kerjakan di VPS staging, hasil ditulis di bagian "Hasil" file ini, push ke branch `hermes/kinerja-3` (jangan merge).

Latar: T4 Hermes 5 gagal `API baca Scalev membalas 400`. Dugaan scope belum terbukti, karena scope kurang biasanya dibalas 401/403. OpenAPI Scalev `GET /v3/products` mewajibkan `store_id` berpola `^([1-9][0-9]*|store_[A-Za-z0-9]+)$`. Aplikasi mengirim `SCALEV_STORE_ID` bila ada, lalu `capabilities.store_id` konektor, lalu `stores.external_id`.

## Batas

- Hanya baca. Jangan tulis apa pun ke Scalev, jangan ubah data staging.
- Jangan cetak token, ID toko, nama produk, atau isi respons ke log, chat atau repo. Cukup kode status, jumlah baris, dan cocok/tidak cocok.
- Jangan simpan `SCALEV_STORE_ID` ke file env atau repo; pakai env sementara satu perintah.
- Cek 5 situs produksi sebelum dan sesudah.

## Langkah

0. Tarik `origin/main-g5fjx8` minimal 7dbc236 dan build ulang image app (Agen AC: galat 4xx Scalev kini menampilkan ringkasan pesan galat, dan `store_id` yang salah format ditolak sebelum memanggil API). Dugaan orchestrator: seed demo mengisi `external_id = 'sim-store-demo'`, yang melanggar pola. Itu satu-satunya nilai yang boleh disebut di laporan bila memang itu isinya, karena nilai sintetis.

1. Di DB staging, untuk tiap toko aktif laporkan: kode toko, apakah `external_id` kosong, dan apakah cocok pola di atas (`external_id ~ '^([1-9][0-9]*|store_[A-Za-z0-9]+)$'`). Juga apakah konektor Scalev toko itu punya `capabilities->>'store_id'` dan apakah cocok pola. Jangan tampilkan nilainya.
2. Ambil ID toko angka dari dashboard Scalev (minta ke pemilik bila perlu). Jalankan dari container app staging:
   `SCALEV_STORE_ID=<angka> npm run katalog:scalev -- --sumber=scalev --toko <kode>`
   Laporkan: kode status/hasil, jumlah produk dan varian, jumlah cocok/tidak cocok dengan SKU staging.
3. Bila masih 400: jalankan sekali tanpa filter toko (kosongkan `SCALEV_STORE_ID` dan pastikan toko tanpa `store_id`, atau pakai `--bentuk` bila tersedia) untuk memisahkan masalah `store_id` dari masalah token. Laporkan kode statusnya.
4. Bila 401/403: tulis "token kurang scope", lalu pemilik membuat token baru dengan scope `product:list` dan `product:read` saja.

## Hasil

(diisi Hermes)
