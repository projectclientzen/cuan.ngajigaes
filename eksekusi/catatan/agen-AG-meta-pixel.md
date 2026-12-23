# Agen AG: nilai pembelian Meta live dan audit pixel Scalev

Branch `agen/meta-pixel` (dari `223fcbd`). Aturan lengkap: `eksekusi/OPERASI.md` bagian 14.

## Dikerjakan
- Klien Meta live meminta `actions` dan `action_values`; `purchaseOf()` mengurainya ke `ad_insights.purchases` / `purchase_value` (kolom migrasi 1111).
- Flag `META_PURCHASE_VALUE_VALIDATED` (bawaan mati). Respons `ads/insights` dan `ads/outside` memuat `purchase_value_status`.
- Audit pixel Scalev: tabel `scalev_pixel_audits` (migrasi 1130), job harian `reconcile:pixel.audit`, `POST /api/v1/ads/outside/pixel-audit` (`settings.write`), panel "Kualitas data pixel".

## Keputusan
- Belum ada mekanisme status validasi konektor di aplikasi, jadi memakai flag env.
- Jenis aksi: pixel web didahulukan, `purchase` cadangan.
- Tanpa aksi pembelian = 0, bukan kosong. Kalau kosong, satu iklan tanpa penjualan membuat seluruh hari "Belum tersedia". Risikonya: kalau bentuk respons nyata berbeda, angkanya 0 dan bukan galat. Karena itu label "belum tervalidasi".
- Tabel baru, bukan `ops_settings`: kunci tabel itu tidak bisa per toko.
- "Nilai order" memakai `gross_revenue` (termasuk biaya tambahan seperti fee QRIS), bukan omzet barang.
- Paginasi berhenti lebih awal hanya bila urutan terbaru-ke-terlama teramati; kalau tidak, dibaca sampai habis.

## Harus dibuktikan Hermes di akun asli (GET saja)
Meta:
1. Insights level `ad` menerima `actions,action_values`; catat `action_type` pembelian yang muncul.
2. Total 7 hari tertutup dibanding kolom "Purchases" dan "Purchases conversion value" Ads Manager (setelan atribusi akun). Cocok: pemilik menyalakan `META_PURCHASE_VALUE_VALIDATED=true`.
3. Iklan tanpa pembelian memang tidak membawa jenis pembelian.
4. Jalankan backfill agar hari lama terisi.

Scalev:
1. `GET /v3/orders` menerima `columns` dan `next_cursor`, mengembalikan keempat kolom; `payment_status` tidak null di daftar.
2. Urutan daftar, jumlah halaman 30 hari, batas laju (429 dan `Retry-After`).
3. Apakah token satu toko mengembalikan order toko lain (audit tidak memfilter toko).
4. Arti `is_purchase_fb`: cocokkan dengan hasil `hermes-7-audit-pixel.md` (setelan event halaman checkout).

## Belum dilakukan / batas
- Tidak ada panggilan nyata ke Meta atau Scalev.
- "Periksa sekarang" berjalan di dalam permintaan HTTP. Toko dengan ribuan order bisa melewati batas waktu proksi; hasil tetap tersimpan dan muncul setelah muat ulang.
- `deploy/env.staging.example` belum memuat flag baru (berkas milik pekerjaan lain).
