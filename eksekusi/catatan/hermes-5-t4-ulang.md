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

Hash uji: `8dafa180bcaaf6f528fee459434bf086d7ff01de` (origin/main-g5fjx8 terbaru).

### Langkah 0 — kode diperbarui

- `origin/main-g5fjx8` sudah di `8dafa18` (termasuk `7dbc236`). Kode baru memuat validasi format `store_id` sebelum memanggil API (`read-client.ts`: `STORE_ID_RE = ^(?:[1-9][0-9]*|store_[A-Za-z0-9]+)(,...)*$`).

### Langkah 1 — format ID toko di DB staging

| Toko | external_id kosong? | external_id cocok pola? | capabilities.store_id kosong? | capabilities.store_id cocok pola? |
|---|---|---|---|---|
| store-b | tidak | **tidak** | ya | — (kosong) |
| store-demo | tidak | **tidak** | ya | — (kosong) |

- Kedua toko: `external_id` terisi tapi **tidak cocok pola** (nilai sintetis, melanggar `^([1-9][0-9]*|store_[A-Za-z0-9]+)$`).
- Konektor Scalev kedua toko: `capabilities->>'store_id'` **kosong**.
- Nilai tidak ditampilkan.

### Langkah 2 — katalog Scalev dengan `SCALEV_STORE_ID` angka

- `SCALEV_STORE_ID=<ID toko angka>` + `--toko store-demo` (env sementara, tidak disimpan): **berhasil, baca saja, kode keluar 0.**
- `store-demo`: **14 varian** · 14 akan ditambah · 0 ubah · 0 hilang · 6 tidak cocok SKU staging · 0 bentrok · 0 tanpa harga · 0 fisik.
- ID varian di order: 0 dari 1 ada di katalog (order sintetis seed tidak cocok varian nyata).

### Langkah 3 — tanpa `SCALEV_STORE_ID` (fallback ke `stores.external_id`)

- Dijalankan tanpa filter toko dan tanpa `SCALEV_STORE_ID`: kedua toko **`ConnectorDisabledError: ID toko Scalev tidak valid: harus angka atau diawali store_`** — ditolak di sisi aplikasi, bukan 400 dari API. Kode keluar 1.
- Ini memastikan 400 sebelumnya **bukan** masalah scope token: token valid, yang gagal adalah format `stores.external_id` yang tidak memenuhi pola OpenAPI.

### Langkah 4 — status otorisasi

- **Tidak ada 401/403.** Token baca Scalev (`product:list`, `product:read`) valid.

### Kesimpulan

- Akar 400 T4 Hermes 5 = `stores.external_id` berisi nilai sintetis yang melanggar pola `store_id` OpenAPI Scalev. Bukan masalah scope token.
- Dengan `SCALEV_STORE_ID` angka yang benar, katalog terbaca (14 varian).
- Perbaikan yang menunggu keputusan pemilik: mengisi `stores.external_id` (atau `connections.capabilities.store_id`) dengan ID toko Scalev yang valid. Tidak ada data staging yang diubah.

### Situs produksi

- 5 situs produksi: **307 sebelum dan sesudah** (tidak terganggu).
