# Agen R · Impor keputusan B1–B5

Branch `agen/impor-keputusan` dari `main-g5fjx8` (56726e0). Semua diuji lokal dengan nilai sintetis. Belum dijalankan di VPS.

## Langkah untuk pemilik

1. Salin `eksekusi/keputusan/keputusan.kosong.yaml` menjadi `keputusan.yaml` di folder yang sama. Berkas ini tidak ikut git.
2. Isi setiap baris. Lihat `keputusan.contoh.yaml` untuk bentuknya (angkanya karangan) dan `KEPUTUSAN-B1-B5.md` untuk arti tiap butir. Jangan tulis sandi, token, nomor HP atau email.
3. Cek isian, dari folder `app/`. Boleh diulang sesering perlu, tidak menyentuh database:
   `npm run aktivasi:cek -- --berkas ../eksekusi/keputusan/keputusan.yaml`
4. Lihat rencana tanpa menulis apa pun (di server, `APP_MODE=test` untuk staging atau `live` untuk produksi):
   `npm run aktivasi:impor -- --berkas ../eksekusi/keputusan/keputusan.yaml`
5. Bila rencananya benar, terapkan:
   `npm run aktivasi:impor -- --berkas ../eksekusi/keputusan/keputusan.yaml --terapkan`
6. Atur sandi tiap pengguna baru. Sandi diketik di terminal (minimal 12 karakter), tidak pernah lewat berkas:
   `npm run aktivasi:atur-sandi -- --login <login>`
   Pemilik dan keuangan mendaftarkan authenticator saat masuk pertama.

Sebelum `--terapkan` di produksi, ambil backup (OPERASI 8).

## Perilaku

- Satu transaksi. Satu butir gagal berarti tidak ada yang tersimpan.
- Jalan kedua dengan berkas yang sama: 0 perubahan.
- Berkas adalah keadaan yang diinginkan untuk yang disebut di dalamnya. Bila target, peran atau pengaturan sudah diubah lewat aplikasi, impor ulang menimpanya lagi (target menjadi revisi baru). Baca hasil dry-run dulu. Akses pengguna yang tercantum disamakan dengan berkas (yang berlebih dicabut). Pengguna, toko dan produk yang tidak tercantum tidak disentuh.
- HPP berversi. Nilai baru butuh `hpp_berlaku_sejak` yang lebih baru.
- `APP_MODE=demo` atau kosong ditolak. Berkas `contoh: true` ditolak di `live`.
- Audit log memakai `pemilik_utama` sebagai pelaku. CLI tidak bisa membuktikan siapa yang mengetik: siapa pun yang punya akses shell dan `DATABASE_URL` bisa menjalankannya.

## Butir yang hanya dicatat

B1.6, B1.7, B1.8, B2.2, B2.3, B3.4, B3.5, B3.6, B3.7, B5.2 dan B5.6 disimpan di `ops_settings` kunci `aktivasi.keputusan`. Aplikasi belum membacanya. B2.2 dan B2.3 tetap diperiksa (dua orang untuk empat mata, cadangan berbeda dari pemilik).

## Keterbatasan aplikasi yang ditemukan

- Tidak ada alur undangan atau atur sandi sebelumnya. `aktivasi:atur-sandi` ditambahkan (CLI di server, bukan tautan undangan).
- Izin hanya mengikuti peran pertama (`roles[0]`). "Marketing + keuangan" hanya mendapat izin peran pertama. PRD 02 mengizinkan peran ganda; ini belum terpenuhi.
- Peran berlaku untuk semua toko pengguna itu. Yang dibatasi per toko hanya akses.
- Alarm: satu kanal dan satu penerima. Jam tenang belum ada. Adaptor email dan Telegram masih terkunci.
- Biaya variabel (B3.4) tetap diinput sebagai biaya nyata di Keuangan, bukan tarif.
