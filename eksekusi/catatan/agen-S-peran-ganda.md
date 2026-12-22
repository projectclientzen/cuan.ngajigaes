# Agen S · Peran ganda, peran per toko, keputusan B1.6–B1.8

Branch `agen/peran-ganda` dari `main-g5fjx8` (232df6d). Diuji lokal dengan data sintetis. Belum di-deploy.

## S1 · Peran per toko (PRD 02)

- Migrasi `0990_peran_per_toko.sql`: kolom `access_grants.roles`, diisi dari `users.roles` untuk baris lama. Grant baru tanpa peran mewarisi peran akun.
- Peran di satu toko = irisan `access_grants.roles` (semua baris toko itu) dan `users.roles`. Peran yang dicabut dari akun hilang di semua toko seketika. Menambah peran di `users.roles` saja (SQL manual) tidak membuka toko mana pun; pakai alat impor.
- Izin efektif = gabungan izin semua peran di toko sesi, dipotong pembatasan produk/PIC seperti sebelumnya. SSE memutus aliran dengan `forbidden_scope` bila izin berubah.
- Larangan yang tetap berlaku untuk orang berperan CS (kecuali juga pemilik): tidak bisa tandai lunas, ekspor order tidak memuat identitas penuh. Daftar di layar tetap seperti CS.
- Empat mata (rekonsiliasi Meta, persetujuan impor CSV) membandingkan ID pengguna, jadi dua peran tidak melewatinya.
- Cabut sesi pengguna lain: target harus punya akses ke toko sesi.
- Halaman server memakai izin efektif sesi (sebelumnya izin peran tanpa pembatasan cakupan).
- Berkas keputusan: `peran_toko: { kode-toko: [peran] }` (opsional) mengganti `peran` di toko itu. `aktivasi:impor` memberi catatan bila satu toko hanya punya satu orang keuangan/pemilik.

## S2 · Keputusan B1.6–B1.8 di mesin saran

Sumber: `ops_settings` kunci `aktivasi.keputusan`. Berlaku untuk semua toko. Butir kosong atau rusak memakai bawaan.

| Butir | Dipakai sebagai | Bawaan |
|---|---|---|
| B1.6 | Kapasitas tes; disebut di saran fatigue. Bila penuh, materi pengganti diminta menunggu | 2 |
| B1.7 | Batas rugi: kelipatan target CPA, atau angka rupiah tetap | 2× target CPA |
| B1.8 | Target CPA per SKU; dibatasi ke batas margin | dihitung dari margin |

- Bila ada keputusan, versi aturan menjadi `saran-v1+k<revisi>`. Revisi naik tiap `aktivasi.keputusan` disimpan.
- Keputusan pemilik menimpa `lossLimitMultiple` dari versi aturan per toko (`/api/v1/ads/rules`).
- Alasan saran berkode `KEPUTUSAN_*` tampil di panel Saran mesin, bagian "Batas yang dipakai".
- B1.6 tidak menahan pembuatan eksperimen. Kapasitas per eksperimen (kolom `capacity`) tidak berubah.

## Belum

- Belum ada layar untuk mengubah peran atau keputusan B1.6–B1.8; jalurnya `aktivasi:impor`.
