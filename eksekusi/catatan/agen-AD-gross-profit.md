# Agen AD: gross profit, ROAS, dasar target, fee Scalev

Branch `agen/gross-profit` (dari `9b5ef2c`). Definisi metrik: `eksekusi/OPERASI.md` bagian 14.

## Dikerjakan
- `grossProfit()` / `roas()` dan blok `gross` di `buildStatement` (`app/src/domain/finance.ts`).
- Ringkasan: KPI ke-4 "Gross profit"; ROAS di kartu Belanja iklan; "ROAS" bisa dipilih di grafik tren. Panel "Gross profit" di Keuangan. Ekspor ringkasan dan keuangan memuat angka yang sama.
- Target dasar `gross_profit`; `actual_state` di respons; realisasi disembunyikan tanpa `finance.read`.
- Migrasi `1110_gross_profit_fee.sql`: `orders.payment_fee`, `scalev_fee`, `fee_expected`; cek `monthly_plans.basis`.
- Rekonsiliasi Scalev mengambil ulang order lunas yang feenya kosong.

## Keputusan desain
- Fee disimpan di kolom order, bukan baris `expenses`: baris biaya beku (tidak bisa diperbarui saat fee susulan datang) dan tidak bisa membedakan kosong dari nol.
- Metrik API `overview.gross_profit` berganti arti (dulu laba kotor). Baris `gross_profit` di `/finance` tetap laba kotor; gross profit ada di `finance.gross`.
- Fee cacat di payload dibaca sebagai tertunda, order lunas tidak dikarantina.
- Belanja Meta belum pernah tersinkron: kartu belanja iklan juga kosong, bukan Rp0.

## Harapan tes yang berubah
- `gross_profit` ringkasan 45.731.000 → 39.278.000 (52.007.000 − 12.729.000) di `api-data`, `api-finance`, `keuangan-api`.
- E2E ringkasan dan Meta tertunda: KPI "Laba operasional" → "Gross profit".
- `scalev-rekonsiliasi`: snapshot sintetis diberi fee yang sama dengan fixture.
- `aktivasi.test.ts` tidak diubah: kegagalan di `9b5ef2c` sudah diperbaiki di basis (`75a2ccc`).

## Belum dilakukan / perlu validasi
- Nama bidang `payment_fee` / `scalev_fee` diambil dari katalog OpenAPI yang dicatat di keputusan B3.4, belum dicek pada payload nyata. Belum diketahui apakah webhook memuatnya.
- Klien Meta live tidak meminta `action_values`; nilai pembelian di produksi kosong sampai divalidasi.
- Setelan event `Purchase` pixel Scalev (checkout atau lunas) belum diperiksa.
- Order lama di VPS ditandai menunggu fee sampai backfill/rekonsiliasi.
- MZ masih perlu memilih dasar "Gross profit" di halaman Target.

## Tambahan: pengukuran 3 lapis tanpa UTM (keputusan pemilik 23 Des)

Ingest UTM dan perubahan `attr-1` dibatalkan, tidak disentuh.

- Migrasi `1111_meta_purchase.sql`: `purchases`, `purchase_value` pada `ad_insights` dan staging (boleh kosong).
- Sinkron harian menyimpan keduanya bila sumber membawanya; sinkron tanpa nilai tidak menghapus nilai tersimpan; koreksi masuk `audit_log`.
- Performa iklan: empat angka "menurut Meta" dan tabel rincian per tingkat; ekspor iklan menambah lima kolom.
- Halaman `/di-luar-iklan`, API `GET /api/v1/ads/outside` (`ads.read`), ekspor jenis `outside`.
- Fixture sintetis `app/src/demo/meta-purchase.ts` (demo dan seed), sengaja membuat 3 hari klaim berlebih.

Keputusan desain:
- Izin `ads.read` (pemilik, keuangan, marketing), sama dengan Performa iklan.
- Satu hari tanpa nilai pada satu iklan membuat klaim hari itu "belum tersedia".
- Hari tanpa baris insight dan tidak tertunda dihitung klaim nol (tidak ada tayangan).
- Total lapis 3 hanya dari hari lengkap.

Harapan tes yang berubah:
- `api-data` ringkasan iklan: bidang baru `meta`.
- `p1-iklan`: baris "Cerita Seorang Istri" dicari di tabel performa karena ada tabel kedua.
