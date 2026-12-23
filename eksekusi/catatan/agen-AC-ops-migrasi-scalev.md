# Agen AC: migrasi tertunda terlihat dan galat Scalev bisa didiagnosis (23 Des 2026)

Branch `agen/ops-migrasi-scalev` dari `main-g5fjx8` (ba8874d). Tidak ada migrasi baru.

## Yang berubah
- `GET /api/v1/health` (baru, publik): `status` dan `migrations {pending, latest_applied, latest_available}`; nomor saja.
- Satu baris peringatan saat web dan tiga worker mulai.
- Alarm kritis `umum:db.migrations_pending` lewat `runChecks`, jadi ikut `ops:check` dan mesin alarm lama. Tidak ada UI baru.
- `next.config.ts`: `db/migrations` disertakan ke keluaran standalone (image web sebelumnya tidak membawanya).
- Galat 4xx Scalev memuat kunci galat/pesan yang disaring; `store_id` divalidasi sebelum memanggil API.
- Fixture `katalog-scalev-pg.test.ts` jalur live memakai `store_simdemo` (ID lama `sim-store-demo` bukan bentuk ID Scalev).

## Diagnosis T4 untuk Hermes (400 dari katalog:scalev)
Dugaan penyebab format `store_id`; **belum dibuktikan** terhadap Scalev nyata (tidak ada jaringan atau kunci di sesi agen).

1. Ambil branch/rilis ini. `npm run db:migrate -- --status`, lalu cadangkan dan `npm run db:migrate` bila ada `[ ]`.
2. `npm run katalog:scalev -- --sumber=scalev --toko <kode>` (baca saja, butuh `SCALEV_API_KEY`).
3. Baca pesan per toko:
   - `ID toko Scalev tidak valid ... (sumber: X)`: betulkan nilai di sumber X. Ambil ID asli dari dashboard Scalev (angka, atau `store_...`). Uji cepat tanpa mengubah database: `SCALEV_STORE_ID=<id> npm run katalog:scalev -- --sumber=scalev --toko <kode>`.
   - `membalas 400. ...`: salin baris itu apa adanya ke laporan; kunci `message`/`errors` menyebut parameter yang ditolak.
   - `membalas 401/403`: token atau scope (`product:list`, `product:read`).
4. Sumber nilai, urutan prioritas: `SCALEV_STORE_ID`, lalu `connections.capabilities.store_id`, lalu `stores.external_id` (`id_scalev` di YAML keputusan).

## Batas
- Alarm butuh worker utama jalan; bila mati, hanya health dan log start yang memberi tahu.
- Bila migrasi yang tertinggal menyangkut tabel yang dipakai `ops:check` atau tabel alarm sendiri, putaran alarm gagal. Health tetap melapor.
- Penyaring pesan galat tidak bisa mengenali nama orang yang ditulis tanpa kutip di dalam pesan Scalev.
- `deploy/Dockerfile` masih memakai `/masuk` sebagai healthcheck; tidak diubah (di luar batas agen).
