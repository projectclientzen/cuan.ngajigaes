# Brief desain NgajiGaes untuk Claude Code

**Status · Arah visual disetujui pemilik · 15 Desember 2026**

Pertahankan desain [prototipe interaktif](prototype/index.html). Pemilik ingin melihat hasil penjualan, mengecek selisih target dan mengambil tindakan dalam satu sesi singkat. Ukur keberhasilan dengan uji F01. Dalam dua menit pemilik harus bisa menemukan gap target, kebutuhan omzet harian, dua kemungkinan penyebab dan bukti transaksi.

## 1. Acuan dan cara menggunakannya

1. Buka tangkapan layar untuk fitur yang sedang dikerjakan di kedua ukuran. Jalankan interaksi yang sama di HTML lokal. Gunakan [panduan demo](prototype/README.md).
2. Ambil warna, jarak, font dan aset dari [tokens.css](eksekusi/desain/tokens.css) dan [theme.css](prototype/src/theme.css). Pecah implementasi menjadi komponen. Jangan memasang aplikasi demo dalam iframe, menjadikan PNG sebagai UI atau menyalin pembentuk HTML mentah ke data pengguna.
3. Untuk perbedaan visual antara PRD awal dan prototipe, ikuti prototipe. Contoh penting meliputi DM Sans, lebar menu 220 px, empat KPI, ilustrasi target dan panel properti editor di kanan. Untuk perhitungan, izin, keamanan, aksesibilitas, revisi dan validasi, ikuti [PRD frontend](PRD-Frontend-NgajiGaes.md), [PRD bisnis](PRD-NgajiGaes.md) dan [ERD](ERD-NgajiGaes.md).
4. Label, waktu, data, jumlah menu, jumlah peringatan, nama produk, target, keputusan dan persentase harus mengikuti respons sesuai cakupan. Gunakan fixture hanya dalam mode simulasi. Bedakan tampilan acuan dengan rancangan tambahan di bagian 5.

### Galeri referensi

| Layar atau keadaan | Desktop | Ponsel |
|---|---|---|
| FE02 · Ringkasan | [1440 px](eksekusi/layar/ringkasan-1440.png) | [390 px](eksekusi/layar/ringkasan-390.png) |
| FE03 · Keuangan | [1440 px](eksekusi/layar/keuangan-1440.png) | [390 px](eksekusi/layar/keuangan-390.png) |
| FE04 · Target bulanan | [1440 px](eksekusi/layar/target-1440.png) | [390 px](eksekusi/layar/target-390.png) |
| FE04 · Ubah target Rp60 juta | [1440 px](eksekusi/layar/ubah-target-1440.png) | [390 px](eksekusi/layar/ubah-target-390.png) |
| FE05 · Produk & tes | [1440 px](eksekusi/layar/produk-1440.png) | [390 px](eksekusi/layar/produk-390.png) |
| FE07 · Performa iklan | [1440 px](eksekusi/layar/iklan-1440.png) | [390 px](eksekusi/layar/iklan-390.png) |
| FE07 · Detail dan indikasi fatigue | [1440 px](eksekusi/layar/detail-iklan-1440.png) | [390 px](eksekusi/layar/detail-iklan-390.png) |
| FE08 · Kontak | [1440 px](eksekusi/layar/kontak-1440.png) | [390 px](eksekusi/layar/kontak-390.png) |
| FE09 · Editor alur | [1440 px](eksekusi/layar/pipeline-1440.png) | [390 px](eksekusi/layar/pipeline-390.png) |
| FE09 · Hasil simulasi STOP | [1440 px](eksekusi/layar/izin-dicabut-1440.png) | [390 px](eksekusi/layar/izin-dicabut-390.png) |
| FE11 · Broadcast | [1440 px](eksekusi/layar/broadcast-1440.png) | [390 px](eksekusi/layar/broadcast-390.png) |
| FE11 · Draf dan pratinjau | [1440 px](eksekusi/layar/draf-1440.png) | [390 px](eksekusi/layar/draf-390.png) |
| FE12 · Penjelajah data | [1440 px](eksekusi/layar/data-1440.png) | [390 px](eksekusi/layar/data-390.png) |
| FE13 · Pengaturan | [1440 px](eksekusi/layar/pengaturan-1440.png) | [390 px](eksekusi/layar/pengaturan-390.png) |
| FE02 · Meta tertunda | [1440 px](eksekusi/layar/meta-tertunda-1440.png) | [390 px](eksekusi/layar/meta-tertunda-390.png) |

Setiap gambar adalah tangkapan Chrome dari HTML lokal berisi data sintetis. Halaman panjang menampilkan seluruh konten. Dialog diambil sesuai tinggi viewport. Untuk melihat perilaku asli, jalankan prototipe lalu buka menu terkait.

## 2. Identitas dan spesifikasi komponen

### Bahan siap pakai

| Aset | Penerapan |
|---|---|
| [Logo buku dan bintang](eksekusi/desain/ngajigaes.svg) | 36 × 36 di kiri tulisan NgajiGaes. Pertahankan proporsi dan warna. Gunakan alt kosong bila ada teks nama di sampingnya |
| [Ilustrasi masjid](eksekusi/desain/target.svg) | Dekorasi kartu target. Posisi absolut bawah −1 px, lebar penuh, tinggi 35% pada desktop dan 36% pada ponsel. Abaikan interaksi pointer dan pembaca layar |
| [Font dan ikon lokal](prototype/assets/) | DM Sans bobot 400, 500, 600, 700, 800. Fraunces 600. Ikon Lucide dari sumber tepercaya. Bawa berkas lisensi saat menyalin aset. Hindari dependensi font eksternal |
| [CSS dasar](eksekusi/desain/tokens.css) | URL font relatif ke folder saat ini. Sesuaikan URL setelah menyalin ke aplikasi. Gunakan variabel yang sama pada seluruh komponen |

### Warna

| Penggunaan | Nilai |
|---|---|
| Latar halaman, permukaan, batas | `#F6F8F7`, `#FFFFFF`, `#E2E8E5` |
| Teks utama, judul, teks sekunder | `#192E2B`, `#133630`, `#6C7D7A` |
| Aksi utama, hover, fokus | `#066552`, `#084D41`, outline 3 px `#59BFA6` offset 2 px |
| Menu terpilih | Teks `#00634F` pada `#E2F3ED` dengan ikon sewarna |
| Ikon dan grafik mini omzet, order, belanja, laba | `#09866C`, `#447CCC`, `#CE8323`, `#8062BE` |
| Sukses dan perhatian | `#047953` di `#E5F6EE`, `#98600E` di `#FFF2DA` |
| Gagal, informasi, netral | `#BB4A38` di `#FCEBE8`, `#3F67A9` di `#E8F1FF`, `#61726C` di `#EDF1EF` |
| Panel target | Gradasi 122° dari `#064C42` melalui `#0B604F` pada 76% ke `#156D59`, teks putih, lingkaran tipis kanan atas |

Nilai tersebut adalah acuan visual. Periksa pasangan warna pada ukuran sebenarnya. Gelapkan teks sekunder dan status yang gagal kontras 4,5∶1 untuk teks biasa. Ikon dekoratif boleh lembut. Status bermakna selalu mempunyai label. Warna hijau naik hanya untuk metrik yang kenaikannya menguntungkan. Tampilkan kenaikan belanja dalam kuning.

### Tipografi, ukuran dan perilaku

| Elemen | Aturan awal desktop |
|---|---|
| Wordmark dan H1 | Fraunces 600. Wordmark 23 px. H1 `clamp(30px,2.4vw,39px)`, tinggi baris 1,18 dan jarak huruf −1,15 px |
| H2 dan isi | DM Sans, H2 18/700, isi 14 px per 1,45, judul baris 14/600. Pakai 16 px untuk isi panjang dan input ponsel. Metadata singkat 12 px |
| Nilai utama | DM Sans 700, `clamp(23px,1.92vw,33px)`. Angka tabel rata kanan dan tabular. Gunakan `id-ID`, contoh Rp52.007.000, 65,0%, 3,43× |
| Panel | Putih, batas 1 px, radius 17 px, bayangan `0 2px 4px #16352604`. Padding umum 22 × 24 px. Tabel memiliki baris selebar panel |
| Tombol | Tinggi visual 41 px, padding horizontal 15 px, radius 10 px, bobot 600. Primer hijau, sekunder putih dengan garis. Target sentuh minimal 44 × 44 px melalui ruang tambahan tanpa tumpang tindih |
| Input | Tinggi minimal 42 px, radius 9 px, label tetap di atas, hint dan pesan kesalahan terhubung. Nilai tidak hilang saat validasi gagal |
| Dialog | Lebar minimum antara 472 px dan 94vw, tinggi maksimal 88dvh, radius 20 px. Judul tetap di atas. Latar gelap transparan dan blur 3 px. Pada formulir panjang di ponsel gunakan panel penuh |
| Tabel | Header `#F8FAF9`, garis `#EDF0EE`, hover `#F6FAF8`. Nominal dan persentase rata kanan. Bila ada aksi di dalam baris, pisahkan link detail dan tombol aksi |
| Umpan balik | Transisi warna sekitar 160 ms. Hormati reduced motion. Toast untuk sukses sementara. Konflik, kesalahan dan peringatan sumber bertahan dekat konteksnya |

## 3. Tata letak responsif

| Lebar | Navigasi | Isi |
|---|---|---|
| >1280 | Sidebar putih tetap 220 px. Header 66 px | Lebar main maksimum 1620 px, padding 30 px atas dan `clamp(22px,2.6vw,48px)` samping, gap 20 px |
| 1101–1280 | Sidebar 199 px | Gap 15 px, padding panel dipadatkan, panel properti editor 260 px |
| 768–1100 | Menu 228 px terbuka dari kiri dengan latar redup. Saat tutup keluarkan dari urutan tab | Empat KPI, panel kiri dan kanan sekitar 1,72∶1. Sembunyikan detail sekunder secara bertahap pada ≤900 |
| 320–767 | Header 58 px dengan hamburger, nama, cari, penanda simulasi dan notifikasi | Padding 20 × 15 px, radius 14 px, gap 13 px. KPI 2 × 2 bergap 11 px. Panel lain satu kolom. Aksi pindah ke bawah judul |
| ≤400 dan ≤355 | Hilangkan simbol logo bila sempit, pertahankan nama | Kurangi padding KPI menjadi 11 px. Pada ≤355, margin isi 10 px dan sembunyikan ikon sekunder sebelum memendekkan angka |

Sidebar memuat **Dashboard** (Ringkasan, Keuangan, Target bulanan), **Marketing** (Produk & tes, Performa iklan), **CRM** (Kontak, Pipeline CRM, Broadcast), **Lainnya** (Penjelajah data, Pengaturan). Di bawah letakkan status tiga integrasi lalu profil sesuai sesi. Tampilkan jumlah pipeline dari server. Jangan menambah item menu untuk tiap subhalaman.

Header desktop memuat breadcrumb, pencarian cepat, status simulasi saat relevan, dan notifikasi. Tambahkan pilihan toko di area konteks bila akses mencakup beberapa toko. Gunakan judul di kiri, periode dan aksi di kanan. Pencarian lewat ⌘K atau Ctrl K menemukan menu, produk dan ID order sesuai izin. Escape menutup lapisan teratas dan memulihkan fokus.

## 4. Ringkasan yang harus dipertahankan

```text
┌ Sidebar ┬ Dashboard / Ringkasan                 Cari   Simulasi   Lonceng ┐
│         │ Ringkasan bisnis                              Periode    Ekspor │
│         │ Omzet lunas  │ Order lunas │ Belanja iklan │ Laba operasional  │
│         │ Tren omzet lunas dan pembanding           │ Target bulan ini   │
│         │ Produk terlaris                           │ Perlu perhatian    │
│ Sumber  │                                                                 │
│ Profil  │                                                                 │
└─────────┴─────────────────────────────────────────────────────────────────┘
```

- **KPI**. Empat kolom setara. Padding 18/20/16 px. Ikon 30 px pada latar warna 11%, label, panah detail, nominal, perubahan dan grafik mini. Tombol omzet atau order membuka order lunas unik, belanja membuka iklan, laba membuka keuangan. Sertakan rumus, sumber, revisi dan cakupan pada detail. Pembanding nol menampilkan “Belum bisa dibandingkan”.
- **Tren**. Proporsi kolom `minmax(0,1.96fr) minmax(315px,1fr)`. Tinggi awal dua panel 337 px. Grafik saat ini hijau `#008164` 2,7 px dengan area memudar, pembanding putus-putus `#A8B9BF` 2 px. Gunakan skala yang sama, termasuk nilai negatif. Putuskan garis di titik data hilang. Pilih metrik dari kanan atas. Hover, fokus atau ketuk menampilkan dua tanggal dan nilai. Satu hari memakai dua batang. Alternatif tabel tersedia.
- **Target**. Bulan dan pensil, persentase 45 px, realisasi dari target, progres, kebutuhan per hari lalu ilustrasi. Batang berhenti di 100%, teks boleh melebihi 100%. Pensil hanya untuk pengubah berizin. Target tetap bulanan saat grafik berganti periode. Klik nominal menuju bukti pada cakupan bulan yang benar.
- **Produk**. Urut berdasarkan omzet terpilih, tampilkan empat teratas dan “Lihat semua”. Sampul mini 31 × 41 px, judul, format, unit dan omzet. Klik membuka detail SKU dan daftar transaksi.
- **Perlu perhatian**. Tiga prioritas teratas, badge jumlah dan tautan tugas. Peringatan sumber mengarahkan ke koneksi. Tugas ke antrean CS. Masalah materi ke detail iklan. Produk siap ke detail eksperimen. Jika bersih, tampilkan “Tidak ada tindakan mendesak”.
- **Ponsel**. Pertahankan urutan KPI → tren → target → produk → perhatian. Tinggi awal tren 297 px dan target 306 px, beri ruang tambahan untuk pembesaran teks. Nominal harus tetap terbaca utuh atau dapat dibuka penuh.


## 5. Spesifikasi per layar

**Acuan** berarti tampilan dasar ada di galeri. **Tambahan** adalah arahan implementasi yang mengikuti pola komponen di atas. Halaman login, detail eksperimen dan pemantauan penuh belum memiliki gambar tersendiri. Hindari menganggap contoh simulasi sebagai fitur produksi yang sudah berfungsi.

| ID dan rute | Komposisi visual | Interaksi dan hasil |
|---|---|---|
| FE01 `/masuk` · tambahan | Satu panel putih maksimal 420 px di tengah latar aplikasi. Logo, judul “Masuk ke NgajiGaes”, identitas, kata sandi, tombol dan pesan bantuan | Sediakan mode verifikasi lanjutan, sesi habis, kesalahan generik. Kembali ke rute internal yang diizinkan. Tanpa sidebar sebelum login |
| FE02 `/ringkasan` · acuan | Ikuti bagian 4 | Saat kembali dari rincian, kembalikan filter, halaman, posisi gulir dan fokus awal |
| FE03 `/keuangan` · acuan | Empat KPI, laporan laba rugi di kiri, pagu dan status pembayaran di kanan. Subtotal lebih tebal. Tambahkan tab Pencairan dan Rekonsiliasi | Klik biaya melihat bukti dan kelengkapan. Tampilkan refund pada tanggal refund. Pisahkan saldo, pencairan dan kas. Biaya kosong diberi label sementara |
| FE04 `/target` · acuan | Realisasi, laju target, selisih, kebutuhan, proyeksi. Tambahkan grafik kumulatif, tab revisi dan bobot harian | Form bulan, cakupan, dasar, target, pagu, alasan. Perlihatkan dampak sebelum simpan. Tangani target kosong, hari pertama, akhir bulan, kelebihan dan konflik revisi |
| FE05 `/produk` dan `/produk/:id` · acuan | Tab Semua, Aktif, Diuji, Siap. Daftar dengan format, status, unit, omzet dan biaya. Detail mencakup SKU, HPP berlaku, bundel dan kesiapan | Pisahkan status jual dari tes. Produk aktif dapat diuji. Tampilkan satu kali pada Semua. Dari detail bisa buka order, tes dan iklan terkait |
| FE06 `/eksperimen/:id` · tambahan | Breadcrumb Produk & tes, judul hipotesis, status, pemilik. Pagu, realisasi dan batas rugi di atas. Tabel materi dan jadwal evaluasi di bawah | Pilih lingkup dan pembanding. Catat keputusan dengan bukti dan alasan. Hasil sementara menjelaskan data yang ditunggu |
| FE07 `/iklan` dan `/iklan/:id` · acuan | Empat ringkasan dalam satu panel bersekat. Tabel iklan berisi nama, biaya, CTR, paid, CPA, ROAS dan status. Di atas tabel tambahkan pemilih akun, kampanye, ad set, iklan | Klik baris membuka perbandingan, frekuensi, data belum terpetakan, order teratribusi, alasan dan tombol Catat keputusan. Ponsel memprioritaskan nama, biaya dan ROAS. Detail menampung seluruh metrik |
| FE08 `/kontak` dan `/kontak/:id` · acuan | Tab izin, pencarian, avatar inisial, identitas sesuai hak, order, nilai dan status. Detail berupa riwayat berurutan | Tampilkan pembelian, hak akses SKU, pesan, tugas, tag dan izin per tujuan. Penghentian terlihat segera dan tugas mencatat alasannya. Jangan membuka identitas lengkap ke marketing |
| FE09 `/pipeline/:id/editor` · acuan | Lihat bagian 6 | Versi, penyimpanan, validasi dan hasil simulasi harus dapat dibedakan |
| FE10 `/pipeline/:id/pantau` dan `/tugas` · tambahan | Gunakan kanvas editor dalam mode baca. Tampilkan jumlah peserta per blok, waktu tunggu, error. Daftar tugas memakai pola Kontak dan filter PIC, tahap, tenggat | Klik blok membuka peserta dan alasan. Klik peserta membuka lintasan nyata, versi dan tugas. Pengguna CS melihat tugas penugasannya. Tampilkan jeda atau batal berdasarkan izin |
| FE11 `/broadcast` · acuan | Daftar draf dan alur. Detail draf menampilkan nama, produk, template, isi, contoh pesan dan perhitungan audiens | Tambahkan urutan Segmen → Pesan → Tinjau → Persetujuan → Jadwal → Hasil. Tunjukkan kandidat dan pengecualian tanpa hitung ganda. Simulasi berakhir pada pratinjau. Status diterima penyedia berbeda dari sampai |
| FE12 `/data` · acuan | Tab status, pencarian, tabel dan paginasi. Tambahkan pilihan sumber, kolom tersimpan dan ekspor sesuai hak | Pertahankan cakupan asal dan jumlah unik seluruh hasil. Filter sensitif tidak masuk URL. Beri status ekspor dan peringatan bila revisi berubah |
| FE13 `/pengaturan` · acuan | Kartu koneksi Scalev, Meta, WooWa, status dan waktu sukses. Tambahkan tab tim, toko, audit dan pemulihan | Hanya demo memiliki tombol pemicu Meta tertunda dan reset. Produksi menampilkan langkah perbaikan sesuai izin. Jangan tampilkan rahasia API atau payload kontak |

## 6. Pipeline CRM sebagai editor visual

Pertahankan [kanvas dan properti](eksekusi/layar/pipeline-1440.png). Pengguna menyusun proses lewat diagram. Daftar tugas dan pemantauan melengkapi diagram itu.

1. **Atas**. Judul Pipeline CRM dan keterangan singkat. Di kanan, pilih alur lalu Simulasikan. Menu pemilih juga menawarkan Buat kosong dan Salin draf. Bedakan pengingat bayar, checkout terhenti, upsell dan cross-sell.
2. **Toolbar**. Label Draf beserta versi, jumlah blok, kondisi simpan. Kanan berisi urungkan, ulangi, kurang, nilai zoom, tambah dan Sesuaikan. Tinjau versi merupakan jalur terpisah dari simulasi. Tampilkan status aktif dan jeda dengan teks.
3. **Kanvas**. Latar `#F8FBFA`, pola titik `#CBDCD6` tiap 18 px. Tinggi awal minimal 490 px pada desktop. Blok putih 204 × 82 px pada 100%, radius 14 px. Ikon kiri, tipe kecil dan judul tebal. Blok terpilih memiliki batas `#0B8A6D` dan halo 4 px. Nama panjang boleh menambah tinggi. Hitung ulang titik sambungan.
4. **Garis**. Panah `#92ACA3` 1,8 px, jejak simulasi `#058A65` 3 px. Label Ya, Tidak dan Tidak pasti dalam kotak putih. Posisi blok bebas. Urutan mengikuti ID dan port. Jangan membuat logika tergantung koordinat atau nomor blok contoh.
5. **Properti**. Panel kanan 286 px, padding 22 px, batas kiri. Pilih blok, ubah nama, konfigurasi sesuai jenis, tujuan dan Simpan perubahan. Sisipkan blok dari panel atau garis. Sediakan pemicu, kondisi, jeda, pesan, tugas, tag, tahap, penawaran dan akhir. Hapus dengan penjelasan dampak. Dukung pilihan tujuan via keyboard.
6. **Kondisi**. Nama hanya teks. Simpan jenis aturan, operator, nilai dan grup DAN/ATAU secara terstruktur. Timer memerlukan acuan, satuan dan tenggat. Untuk pesan, pilih koneksi, tujuan, versi template dan variabel. Data belum pasti menuju pemeriksaan ulang terbatas atau tugas manusia.
7. **Simpan dan validasi**. Tampilkan Menyimpan → Tersimpan beserta waktu, atau Gagal menyimpan dengan Coba lagi. Simpan otomatis draf dan posisi. Saat revisi bentrok, tawarkan muat ulang atau simpan salinan. Klik kesalahan mengarahkan ke blok. Cegah aktivasi bila ada siklus, blok yatim, dua pemicu, port kosong, template atau timer tidak valid.
8. **Simulasi**. Gunakan jam virtual, sorot jalur dan tampilkan linimasa waktu kumulatif, hasil percabangan, preview dan alasan batal. Tindakan utamanya Lihat jalur. Sediakan contoh lunas sebelum timer, tanpa izin, STOP, status tertunda, target sudah dimiliki dan pembelian saat jeda.
9. **Versi**. Tinjauan memperlihatkan perubahan, jumlah peserta yang tinggal di versi lama dan validasi. Aktivasi hanya bagi pemilik berwenang di lingkungan yang diizinkan. Jeda, lanjut, batal dan pemulihan versi memakai dialog berbeda. Peserta lama tetap mengikuti versi awal. Izin dan status pembayaran selalu diperiksa kembali.
10. **Ponsel**. Gunakan kanvas lokal yang bisa digeser, Sesuaikan dan navigator langkah. Properti berada di bawah pada acuan. Untuk formulir panjang gunakan panel penuh lalu kembalikan fokus ke blok. Semua langkah harus bisa dilakukan tanpa drag. Jangan menimbulkan scroll mendatar seluruh halaman.

## 7. Keadaan data dan pesan antarmuka

| Keadaan | Respons yang dilihat pengguna |
|---|---|
| Memuat | Placeholder mengikuti geometri panel. Pertahankan tinggi grafik. Jangan berkedip menjadi Rp0 |
| Kosong dan lengkap | “Belum ada order pada periode ini” dan Atur ulang filter. Gunakan 0 bila sumber mengonfirmasi nol |
| Null, parsial, tidak sebanding | Tampilkan “Belum tersedia”, “Sementara” atau “Belum bisa dibandingkan” sesuai alasan. Beri cara melihat data yang kurang |
| Meta terlambat | Pita kuning di atas judul, teks “Biaya Meta terakhir 21.30 WIB. Laba sementara, saran iklan ditahan.” dengan waktu dinamis. Pertahankan angka terakhir dan order terbaru. Tahan keputusan yang memerlukan data tersebut |
| SSE terputus | Tampilkan waktu terakhir. Setelah pulih, perbarui panel terdampak sekali. Pertahankan input, fokus, gulir, grafik yang dipilih dan draf |
| Izin ditolak atau sesi habis | 403 menjelaskan batas peran tanpa data tersembunyi. 401 kembali ke login dan membersihkan cache pribadi |
| 409 atau 422 | Pertahankan input. Konflik menawarkan salin atau muat ulang. Validasi mengarahkan fokus ke kolom atau blok |
| 429 atau gangguan layanan | Beri waktu coba lagi, pertahankan data terakhir. Periksa hasil operasi tulis sebelum mengulang |
| Pesan tanpa bukti | “Status belum diketahui”. Tampilkan tindakan Periksa status. Cegah kirim ulang sampai terverifikasi |

## 8. Pemeriksaan visual sebelum menyatakan selesai

- [ ] Gunakan data contoh yang sama, mode Pemilik, WIB, hari ke-15 ditutup, lebar 1440 × 1120 dan 390 × 844, skala 1×. Tunggu font termuat. Ambil screenshot aplikasi yang dibangun, simpan terpisah di `bukti/<tahap>/`.
- [ ] Bandingkan bersebelahan dengan dua acuan per rute. Periksa bentuk logo, warna, sidebar, baseline judul, urutan menu, proporsi kolom, garis grafik, posisi ilustrasi dan pemenggalan nominal. Catat selisih yang memang diperlukan demi aksesibilitas atau fungsi.
- [ ] Uji tambahan 320, 768, 1024 dan 1280 px, zoom teks 200%, keyboard, sentuh, dan reduced motion. Kanvas dan tabel boleh bergulir di dalam wadah. Halaman utama tidak bocor ke samping.
- [ ] Uji nominal panjang, nama produk tiga baris, nol, minus, null, tanpa izin dan keterlambatan. Setiap menu dan aksi terbuka, tersimpan atau memberi alasan mengapa ditahan.
- [ ] Jalankan F01–F16 sesuai [PRD frontend bagian 12](PRD-Frontend-NgajiGaes.md). Cocokkan tangkapan layar dengan hasil interaksi. Pengujian gambar saja tidak membuktikan data, izin dan pengiriman benar.
- [ ] Untuk memperbarui salinan pembanding saja, jika paket Playwright dan browsernya sudah tersedia, jalankan `node eksekusi/capture.cjs bukti/prototype`. Skrip ini hanya membuka prototipe offline. Jangan gunakan hasil skrip tersebut sebagai bukti aplikasi baru.

