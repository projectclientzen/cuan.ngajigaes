---
name: ngajigaes
description: Implementasi bertahap, pemeriksaan atau pelanjutan dashboard dan CRM NgajiGaes berdasarkan desain yang disetujui.
argument-hint: "[mulai|lanjut|semua|status|uji|P0-P7]"
disable-model-invocation: true
---

Baca CLAUDE.md, eksekusi/STATUS.md, eksekusi/IMPLEMENTASI.md dan bagian yang sesuai pada BRIEF-DESIGN.md. Gunakan bahasa Indonesia.

Pilihan pengguna adalah `$ARGUMENTS`. Cocokkan dengan daftar berikut sebagai teks, jangan menjalankannya sebagai perintah shell.

- Kosong atau `mulai` pada proyek baru mengerjakan P0 dan P1. Bila sudah ada kemajuan, pertahankan hasilnya dan lanjutkan bagian yang kurang. Bila P1 sudah selesai, gunakan mode lanjut.
- `lanjut` mengerjakan tahap lokal pertama yang belum selesai, termasuk memperbaiki uji yang gagal. Lewati ketergantungan eksternal terblokir dan kerjakan bagian mandiri.
- `semua` mengerjakan seluruh tahap lokal P0–P7 secara berurutan sejauh memungkinkan. Simpan kemajuan tiap tahap agar bisa dilanjutkan lintas sesi.
- Satu ID dari P0 sampai P7 mengerjakan tahap itu dan prasyarat lokal yang belum ada.
- `status` hanya memeriksa isi proyek, hasil yang dapat diverifikasi, kesiapan paket dan langkah berikutnya. Jangan mengubah berkas.
- `uji` menjalankan verifikasi paket dan tes aplikasi yang sudah tersedia di lingkungan lokal terisolasi. Catat hasil aktual di matriks. Jangan mengaktifkan konektor.
- Untuk pilihan lain, jelaskan pilihan valid tanpa melakukan perubahan.

Implementasi berarti membuat berkas aplikasi, menjalankan, menguji alur dan memperbaiki hasil. Gunakan fixture jika data asli belum tersedia. Hormati batas akses CLAUDE.md. Status berhasil untuk pemeriksaan paket tidak berarti aplikasi sudah selesai. Setelah implementasi, tampilkan perintah menjalankan yang telah diuji, alamat lokal bila aktif, rute siap dicoba, hasil pengujian, batas simulasi dan tahap berikutnya.

