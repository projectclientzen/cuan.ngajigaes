# Agen T · After-sales dan Peta Produk

Spesifikasi: [2026-12-22-after-sales-peta-produk.md](../spesifikasi/2026-12-22-after-sales-peta-produk.md). Branch `agen/after-sales` dari `main-g5fjx8` (0314498). Migrasi 1000–1019.

## Rencana

1. Domain murni `app/src/domain/product-map/` (validasi tangga, perencana tawaran, angka) dipakai demo dan PostgreSQL.
2. Migrasi 1000: tabel tema, versi, anak tangga, antrean, balasan masuk; jenis peluang `after_sales` + tahap baru; tag boleh `:`.
3. Mesin: kartu after-sales, antrean prioritas, kedaluwarsa, refund/STOP, `message.replied`, impor tag CSV.
4. API + izin `maps.*`.
5. UI `/peta-produk` (diagram desktop, daftar bertingkat ponsel).
6. Demo "contoh" + 3 contoh alur.
7. Tes (12 uji bagian 9), screenshot `bukti/after-sales/`.

## Keputusan desain

| Hal | Keputusan | Alasan |
|---|---|---|
| Kartu after-sales | Jenis peluang baru `after_sales`, satu per (order lunas, alur) | Kartu akuisisi sudah `menang` saat lunas, tahapnya tidak bisa digerakkan |
| Kapan kartu dibuat | Alur berpemicu `access.granted` yang punya blok Ubah tahap ke tahap after-sales | Template upsell lama tidak berubah perilaku |
| `kandidat` | Kartu tetap di `kandidat` selama antreannya belum habis, lalu `selesai` | Pemilik bisa lihat siapa yang menunggu tawaran |
| Urutan antrean | Prioritas lalu umur anak tangga; prioritas rendah tidak menyalip walau jedanya sudah lewat | Teks spesifikasi "pilih prioritas tertinggi, sisanya antre" |
| Jangkar jeda | Waktu masuk `kandidat` bila lewat `minta_testimoni`, selain itu waktu akses aktif | Spesifikasi 3.1 |
| Versi peta | Versi yang aktif saat kartu dibuat; bila tema baru terbit setelahnya, versi aktif sekarang | Spesifikasi 3.2 |
| Penolakan aktif | Peluang tawaran produk itu ditutup manual dalam 90 hari | Belum ada data penolakan lain |
| Tanpa izin promosi | Anak tangga dilewati | Sama dengan syarat alur upsell lama |
| Jeda balasan | Dihitung dari tugas "Balas pelanggan" yang masih terbuka, tanpa flag baru | Selesai tugas = lanjut |
| Batas frekuensi | Pesan tawaran peta dan pesan kartu after-sales ditunda; pesan lain tetap dibatalkan seperti sekarang | Spesifikasi 3.3 butir 5 tanpa mengubah alur lama |
| Tunggu webinar | Mode tunggu baru `datetime` (tanggal + jam WIB) | Mode `clock` hanya "jam HH:MM berikutnya", tidak bisa H-1 |

## Sisa kerja

Diperbarui di akhir sesi.
