# NgajiGaes • Prototipe dashboard dan data frontend

[Buka dashboard](index.html) · [Ringkasan desktop](preview/desktop.png) · [Ponsel](preview/mobile.png) · [Pipeline](preview/flow.png) · [Iklan](preview/ads.png)

Buka **index.html** di browser setelah mengekstrak ZIP. Semua data, font, ikon dan kode sudah tertanam dalam file. Kamu bisa memindahkan HTML itu saja untuk demo offline. Gunakan browser biasa bila pratinjau file tidak menjalankan JavaScript.

**Mode simulasi · Pemilik · 15 Desember 2026, 23.59 WIB.** Nama, produk, kontak, angka, waktu sinkron dan kondisi koneksi adalah contoh. Tidak ada login, permintaan ke akun asli, pengiriman WhatsApp, perubahan iklan atau penyimpanan di server. Jangan isi data pelanggan atau kredensial asli.

## Uji singkat untuk pemilik

| Coba | Yang perlu diamati |
|---|---|
| Ringkasan → Omzet lunas → pilih satu order → kontak | Buka transaksi di balik angka ringkasan dan lihat riwayat pembeli. Ubah periode laporan untuk mengecek pembanding yang sama panjang. |
| Pensil pada Target Desember → masukkan 60000000 | Kebutuhan turun menjadi Rp499.563 per hari untuk 16 hari tersisa. Target selalu mengikuti satu bulan penuh. |
| Keuangan → Belanja Meta | Bandingkan laba kotor, potongan biaya, pagu bulanan dan belanja aktual. |
| Produk & tes → Diuji atau Siap | Lihat hasil tes dua produk dan contoh produk yang siap diuji. |
| Performa iklan → Cerita Seorang Istri | Periksa perubahan frekuensi, CTR dan CPA periode 1–15 Des. Catat keputusan lokal. Iklan Tanya Jawab Keluarga tetap menyumbang biaya meskipun belum memiliki pembelian teratribusi. |
| Pengaturan → simulasi Meta tertunda → Ringkasan | Omzet tetap tersedia. Biaya dan laba ditandai sementara, saran ditahan. Pulihkan dari Pengaturan. |
| Pipeline CRM → Pengingat pembayaran | Geser blok, ubah jeda 60 menjadi 90 menit, simpan lalu klik **Simulasikan**. Bandingkan jalur belum bayar, sudah lunas, izin dicabut dan status tertunda. |
| Pipeline CRM → menu nama alur | Coba Checkout terhenti, Upsell paket dan Cross-sell produk. Ubah isi pesan, sisipkan tugas CS atau jeda, lalu coba urungkan dan ulangi perubahan. |
| Kontak → Tugas CS, lalu Broadcast | Telusuri pelanggan, ubah izin simulasi, dan buat draf. Tidak ada penerima nyata. |
| Penjelajah data → cari produk → Ekspor | Periksa daftar transaksi hasil filter dan CSV. Gunakan pencarian di bilah atas untuk berpindah menu. |

Perubahan target, draf, alur, tugas dan catatan disimpan di browser melalui `localStorage` bila diizinkan. Akses dari lokasi atau profil lain bisa menampilkan kondisi awal. **Pengaturan → Atur ulang demo** mengembalikan data lokal ke contoh awal.

## Bahan untuk Claude

Mulai dari [PRD frontend](../PRD-Frontend-NgajiGaes.md) bagian 2–10 dan [PRD utama](../PRD-NgajiGaes.md). Gunakan prototipe sebagai referensi visual serta interaksi. Aturan keuangan, hak akses, validasi, persistensi dan aktivasi mengikuti PRD dan [ERD](../ERD-NgajiGaes.md).

| Berkas | Kegunaan |
|---|---|
| [demo.json](data/demo.json) | Data mentah untuk menjalankan ulang tampilan, menghitung metrik, dan menyimulasikan grafik alur |
| [overview.json](data/api/overview.json) | Contoh respons GET /api/v1/overview dengan angka ringkasan, target, 30 hari grafik, kondisi sumber dan antrean tindakan |
| [overview-meta-stale.json](data/api/overview-meta-stale.json) | Respons pembanding saat Meta tertunda. Nilai terakhir masih ditampilkan, status biaya dan laba berubah menjadi `stale`, saran dimatikan |
| [ads-insights.json](data/api/ads-insights.json) | Contoh data per iklan GET /api/v1/ads/insights, termasuk kasus biaya tanpa penjualan dan CPA kosong |
| [app.js](src/app.js) · [pages.js](src/pages.js) · [editor.js](src/editor.js) · [events.js](src/events.js) | Navigasi, perhitungan dan grafik, layar detail, kanvas dan interaksi |
| [theme.css](src/theme.css) · [assets](assets/) | Gaya responsif, DM Sans, Fraunces, ikon Lucide beserta lisensi |

### Model data

- `orders` memuat 995 order dari 16 November sampai 15 Desember. `day` bernilai 0–29. Satu order mewakili satu unit produk. `Lunas` masuk omzet pada tanggal contoh dan `Menunggu` dikeluarkan. Tidak ada refund atau pencairan bank dalam demo.
- `contacts` berisi 480 nama sintetis. `consent` hanya penanda untuk simulasi. `tasks` merujuk ke `orders.id`. Enam produk dipetakan ke status Aktif, Diuji atau Siap.
- `ads` berisi enam iklan. `insights` memiliki 180 baris unik per iklan dan hari. Klik merupakan klik tautan. Frekuensi tersedia sebagai contoh untuk dua periode 15 hari dan tidak dijumlahkan antarhari.
- Di `demo.json`, `product`, `contact` dan `ad` adalah indeks numerik mulai dari 0. Perlakukan `ad: null` sebagai tidak teratribusi. ID 0 valid. Pertahankan urutan array. Pada contoh API, ID berbentuk string dan uang berupa string rupiah tanpa pemisah ribuan. Indeks iklan 0 tampil sebagai `AD-001`.
- Tiap `flows[]` memiliki `nodes` dan `edges`. Garis disimpan sebagai `[asal, tujuan, label]`. Koordinat hanya mengatur posisi. Untuk API draf, petakan ID ke `step_key` stabil dan label kosong, Ya atau Tidak ke port `next`, `yes` atau `no`. Tambahkan penanganan `unknown` di backend. Lihat PRD frontend bagian 10.
- HTML membaca salinan `demo.json` saat dibangun. Tiga JSON dalam `data/api` disediakan untuk pengembangan adaptor frontend terpisah. Cakupannya ilustratif. Samakan nama field dan skema endpoint dengan backend sebelum integrasi.

### Angka untuk uji regresi

Pada 1–15 Desember, 523 order lunas menghasilkan Rp52.007.000. Sebanyak 438 teratribusi ke Meta dan 85 tanpa atribusi. Hitung sekali per order. Belanja seluruh iklan Rp12.729.000. ROAS internal memakai omzet teratribusi dibagi seluruh belanja.

| Komponen | Perhitungan awal |
|---|---:|
| HPP simulasi, 523 × Rp12.000 | Rp6.276.000 |
| Laba kotor | Rp45.731.000 |
| Biaya transaksi, 2,5% | Rp1.300.175 |
| Beban operasional, 15 × Rp235.000 | Rp3.525.000 |
| Laba operasional setelah biaya dan iklan | Rp28.176.825 |
| Target Desember | Rp80.000.000 |
| Kebutuhan per hari, dibulatkan ke atas | Rp1.749.563 |

### Membangun ulang

Jalankan dari folder induk proyek dengan Python 3. Semua dependensi skrip memakai pustaka standar. Perintah pertama mengembalikan JSON ke contoh awal. Lewati jika sedang mengedit data sendiri. Skrip pemeriksaan memakai nilai acuan di atas.

```sh
python3 prototype/src/seed.py
python3 prototype/src/fixtures.py
python3 prototype/src/build.py
```

### Batas prototipe dan langkah implementasi

- Sepuluh halaman mewakili alur pemilik. Peran tim, autentikasi, pembatasan data per toko, audit server, riwayat versi dan sinkronisasi lintas pengguna masih perlu dibuat.
- Editor mendukung empat templat dengan skenario kondisi yang telah ditentukan. Mengganti teks kondisi mengubah label saja. Uji koneksi, penjadwalan, cek izin terakhir dan pengiriman nyata memerlukan backend. Siapkan versi alur, validasi server dan pencegahan pengiriman ganda sebelum aktivasi.
- Bangun adaptor data di server aplikasi. Pertahankan pemisahan Scalev untuk transaksi, Meta untuk belanja dan performa iklan, serta WooWa untuk pesan. Waktu sumber ditampilkan terpisah. Verifikasi ketersediaan event checkout dan status pesan sebelum membuka fitur terkait.
- Ambang contoh iklan, target dan biaya adalah asumsi desain. Verifikasi biaya, periode atribusi dan kecukupan sampel sebelum memakai rekomendasi bisnis. Pemasangan Meta mengikuti [brief Hermes](../BRIEF-HERMES-META-ADS.md).
- Pengujian prototipe di Chrome headless meliputi lebar 320, 390, 768, 1024, 1280 dan 1440 piksel, alur target, order, iklan, CSV, draf, editor serta simulasi. Uji penerimaan produksi F01–F16 tetap terpisah.

