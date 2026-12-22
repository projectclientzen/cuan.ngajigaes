# Agen AB · Celah rendah WooWa (R-33..R-36)

Branch `agen/woowa-celah-rendah`. Migrasi `1090_hapus_id_penyedia.sql`. Tanpa jaringan ke penyedia, kunci, pesan nyata atau deploy.

## Keputusan

- **R-33:** `message_events` tetap append-only. Fungsi `ng_scrub_provider_ref` (pemilik `ng_purge_owner`, EXECUTE untuk `ng_purge_runner`, pola yang sama dengan pembersih 0960) hanya boleh mengubah `provider_ref` dan `event_key`. Trigger menjaga tulisan yang datang sesudah penghapusan.
- **R-34:** pakai `encryptValue` yang sudah dipakai identitas pelanggan, jadi pemilik tidak perlu mengetik ulang saat uji. Nomor polos lama tidak bisa dienkripsi dari SQL, jadi migrasi membuangnya (WooWa belum pernah aktif).
- **R-35:** API meminta `stale_queue: send|simulate`. Syaratnya mengikuti tugas: ada saklar menyala. Umur dihitung dari `created_at`; broadcast terjadwal yang belum jatuh tempo tidak dihitung.
- **R-36:** hanya nginx. Caddy tidak punya pembatas laju. Batas di aplikasi hanya untuk token salah, jadi tidak diubah.

## Lanjutan (dari a8a1172)

- **R-39:** `broadcasts.internal_numbers` dienkripsi dengan `encryptValue`. Migrasi `1091_nomor_uji_broadcast.sql` mengosongkan daftar polos lama (juga pada broadcast terjadwal) dan melonggarkan pemicu kunci isi hanya untuk pengurangan nomor, supaya hapus data bisa mengeluarkan nomor pemiliknya.
- **R-35:** broadcast basi kini ditahan tanpa syarat saklar (bawaan dibatalkan); ini mengganti syarat di butir R-35 di atas untuk broadcast. Pesan alur tetap mensyaratkan saklar menyala. Tes "tanpa saklar" disesuaikan: antrean broadcast dibuat sesudah pemulihan pertama.
- Verifikasi lanjutan memakai `db:migrate` di atas basis data uji yang ada, tanpa `db:reset` (perintah berisi reset ditolak pemeriksa keamanan sesi). Jalankan sekali dari basis kosong saat QC.

## Untuk pemilik

Sesudah migrasi: isi ulang nomor uji internal di Pengaturan bila sebelumnya sudah diisi.

## Sisa

- Dialog antrean lama diuji di peramban dengan jawaban API tiruan (demo tidak punya saklar).
- `flow`, `peta` dan `postpurchase` mengisi `created_at` dari jam basis data; di live sama dengan jam toko.
