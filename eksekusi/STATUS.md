# Status implementasi NgajiGaes

**Titik mulai** · Desain prototipe disetujui. Aplikasi baru belum dibangun. Tugas berikutnya P0 dan P1. Baca [rencana teknis](IMPLEMENTASI.md) dan [matriks uji](UJI.md).

Biarkan baris riwayat yang sudah ada. Setiap sesi memperbarui status saat ini, menambah bukti dan menulis tindakan berikutnya. Status lokal dapat berupa Belum mulai, Berjalan, Terhambat atau Selesai lokal. Verifikasi eksternal dan izin rilis dicatat terpisah.

| Tahap | Hasil | Status lokal | Bukti, penghambat dan langkah selanjutnya |
|---|---|---|---|
| P0 | Fondasi, UI dan sesi demo | Belum mulai | Periksa paket, buat aplikasi di app/ |
| P1 | Ringkasan → order → iklan | Belum mulai | Gunakan data sintetis dan kedua ukuran layar |
| P2 | PostgreSQL, akses, Scalev, SSE | Belum mulai | Uji dengan dua toko terisolasi |
| P3 | Keuangan, target, produk, eksperimen | Belum mulai | Cocokkan nilai kontrol |
| P4 | Meta Ads Insights | Belum mulai | Siapkan adaptor dan kegagalan parsial |
| P5 | CRM, editor dan pemantauan | Belum mulai | Simulasi tanpa kirim |
| P6 | WooWa dan broadcast | Belum mulai | Transport tiruan dan pengujian STOP |
| P7 | Saran bisnis, QA dan kesiapan operasi | Belum mulai | Tinjau bukti penerimaan |

## Pemeriksaan eksternal

| Sumber | Status | Bukti yang masih diperlukan |
|---|---|---|
| Scalev | Belum diuji | Toko, jenis event, validasi webhook, status waktu pembayaran dan rekonsiliasi |
| Meta | Belum diuji | Hermes, izin baca, akun, zona dan mata uang, H01–H10, rekonsiliasi tujuh hari |
| WooWa Eco | Belum diuji | Sesi, batas, penghentian, pesan uji berizin, bukti callback dan hasil aktual |
| VPS dan domain | Belum diuji | Kapasitas, TLS, staging terpisah, backup dan hasil pemulihan |
| Produksi | Belum diaktifkan | Tinjauan pemilik sesuai lingkup yang akan dirilis |

## Catatan per sesi

Salin blok ini saat pekerjaan dimulai. Jangan sertakan kredensial atau identitas pelanggan.

- Waktu WIB, tahap dan tujuan
- Perubahan berkas, keputusan teknis serta perbedaan dari desain
- Perintah yang telah dijalankan dan hasilnya
- Cara menjalankan ulang, alamat lokal dan rute siap diuji
- ID tes, lingkungan, bukti dan kasus yang belum lulus
- Kendala spesifik, bagian yang masih simulasi dan langkah berikutnya

