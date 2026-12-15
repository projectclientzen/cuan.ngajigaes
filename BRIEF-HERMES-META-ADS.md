# Brief Hermes • Pemasangan Meta Ads Insights untuk NgajiGaes

Versi 1.2 • 15 Desember 2026 • Disiapkan untuk pelaksanaan nanti

## 1. Mandat dan batas akses

Hermes, pasang integrasi **baca saja** dari Meta Ads Insights ke backend dashboard NgajiGaes. Pemilik sudah memilih Meta sebagai sumber wajib untuk belanja dan performa iklan. Hasil akhirnya harus bisa direkonsiliasi dengan Ads Manager dan digunakan frontend tanpa ketergantungan pada sesi Hermes.

Baca [PRD utama](PRD-NgajiGaes.md) bagian 04, 16–21 dan 26, [ERD](ERD-NgajiGaes.md) bagian 6, 8 dan 11, serta [PRD frontend](PRD-Frontend-NgajiGaes.md) sebelum bekerja. Bila backend belum tersedia, buat adaptor dan tes dengan data sintetis sesuai struktur proyek yang disepakati. Pisahkan hasil uji lokal dari pemasangan ke akun nyata.

- Minta hanya izin pelaporan `ads_read` dan akses ke akun iklan NgajiGaes yang ditunjuk. Jangan meminta `ads_management` untuk kebutuhan ini.
- Dilarang mengubah iklan, anggaran, audiens atau metode pembayaran. Jangan memasang Pixel baru, mengirim event CAPI, mengunggah pelanggan atau memicu broadcast. Koneksi Scalev dan WooWa yang sedang berfungsi tetap utuh.
- Brief ini adalah spesifikasi. Pelaksanaan di akun, pemasangan di VPS dan aktivasi penjadwal mengikuti penugasan implementasi dari pemilik. Tidak ada token atau kata sandi yang perlu ditempel di chat, Git, screenshot, log atau laporan akhir.

## 2. Hasil yang harus diserahkan

1. Konektor server dengan konfigurasi versi API, daftar akun yang diizinkan, penanganan paginasi, pembatasan laju, pembaruan berkala dan pemulihan kegagalan.
2. Migrasi dan indeks sesuai ERD, contoh konfigurasi tanpa rahasia, pengujian otomatis dan perintah operasional yang benar-benar tersedia di proyek.
3. Endpoint internal yang mendukung layar iklan, keuangan dan kesehatan sinkronisasi pada PRD frontend. Sertakan contoh respons sintetis, dokumentasi kedua jenis laporan dan metode atribusi.
4. Hasil pembandingan tujuh hari penuh, laporan selisih, bukti pengujian akses, prosedur rotasi rahasia dan rollback. Pekerjaan yang belum bisa dibuktikan ditandai belum diuji.

## 3. Pemeriksaan awal dan koneksi

| Periksa | Tindakan dan bukti |
|---|---|
| Runtime | Kenali stack backend, database, mekanisme migrasi, antrean, penjadwal, pengelola rahasia dan prosedur deploy. Pakai pola yang sudah ada |
| Meta Business | Pastikan pemilik bisnis, aplikasi Meta, akun iklan dan pengguna teknis memang terkait. Catat ID tersamarkan dan siapa yang dapat memulihkan akses |
| Izin | Cek akses aplikasi, aset dan token. Pastikan identitas berwenang membaca akun. Jika perlu persetujuan Meta atau pemilik, jelaskan kebutuhan spesifik tanpa memperluas izin diam-diam |
| Versi | Pilih versi Graph API yang didukung aplikasi pada hari pemasangan. Kunci versi secara eksplisit. Catat tanggal pengecekan dan rencana uji upgrade |
| Akun | Baca nama, ID, mata uang dan zona waktu. Pastikan akun cocok dengan daftar izin. Tolak pemuatan ke bisnis lain walaupun token bisa membacanya |
| Pemetaan | Konfirmasi hubungan akun ke toko, sumber pagu, daftar SKU dan parameter UTM yang sudah dipakai. Jangan mengganti URL iklan aktif |

Contoh nama konfigurasi server. Ini bukan nilai produksi. Jangan gunakan awalan variabel publik milik framework frontend.

```dotenv
META_GRAPH_VERSION=<versi-aktif-terverifikasi>
META_ACCESS_TOKEN_REF=<referensi-rahasia-di-server>
META_AD_ACCOUNT_IDS=<id-numerik-dipisah-koma>
META_SYNC_ENABLED=false
META_SYNC_INTERVAL_MINUTES=30
META_STALE_AFTER_MINUTES=60
META_BACKFILL_DAYS=30
META_RECHECK_DAYS=7
```

Aplikasi membaca isi token dari referensi rahasia saat runtime. Pisahkan lingkungan uji dan produksi. Kirim kredensial melalui header Authorization. Redaksi header, parameter rahasia dan tautan paginasi pada HTTP client, pelacakan galat dan log proksi.

## 4. Kontrak pengambilan data

Gunakan metode GET. Contoh berikut adalah pola permintaan, bukan perintah yang sudah dijalankan. Bentuk URL dengan pustaka HTTP agar parameter JSON terenkode. Simpan ID eksternal sebagai teks, termasuk saat diproses JavaScript.

### A. Identitas akun

```http
GET https://graph.facebook.com/{version}/act_{account_id}?fields=id,account_id,name,currency,timezone_name
Authorization: Bearer {runtime_token}
```

Validasi hasil sebelum memuat statistik. Nilai account_id dalam konfigurasi tidak memakai awalan act_. Bila mata uang belum didukung atau batas hari tidak sesuai WIB, simpan laporan sumber terpisah, tampilkan perbedaan dan tahan konsolidasi yang tidak sebanding.

### B. Belanja harian per iklan

```text
GET /{version}/act_{account_id}/insights
level=ad
time_increment=1
time_range={"since":"2026-12-08","until":"2026-12-14"}
fields=account_id,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,date_start,date_stop,spend,impressions,inline_link_clicks
```

Tanggal di atas adalah contoh tujuh hari penuh. Hitung batas aktual menurut zona akun. Laporan baku tanpa breakdown dan tanpa filter yang membuang iklan dengan nol pembelian. Jangan membatasi permintaan ke iklan yang masih aktif hari ini. Simpan nama untuk tampilan dan gunakan ID untuk join. Baris dengan spend dan nol order tetap diperhitungkan.

### C. Reach dan frequency periode

```text
GET /{version}/act_{account_id}/insights
level=ad
time_increment=all_days
time_range={"since":"2026-12-08","until":"2026-12-14"}
fields=account_id,campaign_id,adset_id,ad_id,date_start,date_stop,reach,frequency
```

Sesuaikan level dan field identitas untuk account, campaign, adset atau ad. Minta masing-masing rentang pembanding secara terpisah. Cache berdasarkan akun, tingkat, ID, periode dan filter. Jangan menjumlahkan reach harian atau merata-ratakan frequency. Respons C tidak menambah belanja.

Jika metadata materi dibutuhkan, baca relasi creative terpisah yang didukung akun dan izin. Bila ID materi tidak dapat diverifikasi, tampilkan analisis tingkat iklan dan tandai keterbatasannya. Spend bukan nilai budget. Gunakan pagu internal sampai sumber konfigurasi budget tersendiri terverifikasi.

## 5. Pemetaan ke penyimpanan

| Sumber | Tujuan ERD | Aturan |
|---|---|---|
| Akun, kampanye, ad set, iklan | ad_accounts → ad_campaigns → ad_sets → ads | ID eksternal string. Pergantian nama tidak membuat entitas baru |
| date_start, date_stop | ad_insights.report_date | Keduanya sama untuk baris harian. Pertahankan tanggal lokal akun |
| spend, impressions, inline_link_clicks | ad_insights.spend, impressions, link_clicks | Decimal presisi tetap dan hitungan integer. Nilai tak tersedia berbeda dari nol |
| reach, frequency | ad_period_metrics | Per tingkat dan rentang utuh. Jangan digabung ke fakta harian |
| Pemetaan biaya | ad_product_rules → ad_allocations | Bobot maksimal 100% per iklan dan hari. Tampilkan sisa belum teralokasi |
| Operasi | connections, sync_runs, ad_sync_windows, ad_sources, ad_reconciliations | Catat periode, versi, hasil, sumber dan bukti selisih. Simpan referensi rahasia saja |
| Hubungan order | touches → credits → orders | Kredit primer maksimal satu per order. Pertahankan bantuan WooWa terpisah |

### Siklus sinkronisasi yang diusulkan

1. Mulai dengan satu akun dan satu hari tutup. Periksa respons serta hak akses. Lanjutkan ke tujuh hari penuh untuk rekonsiliasi dan tarik histori awal 30 hari dalam potongan kecil. Perluas bila periode analisis yang disetujui lebih panjang.
2. Setiap 30 menit ambil ulang hari berjalan. Tiap malam cocokkan tujuh hari tutup terakhir dan ambil ulang periode terdampak jika ada koreksi. Interval harus dapat dikonfigurasi sesuai kuota.
3. Gunakan kunci pekerjaan per akun dan rentang. Ikuti paging hingga tuntas, dengan perlindungan terhadap cursor berulang. Jangan menyimpan URL lengkap yang memuat token. Tulis ke area sementara, verifikasi semua halaman, lalu terbitkan satu transaksi atomik.
4. Upsert berdasarkan iklan internal dan tanggal laporan. Abaikan pekerjaan lama yang selesai terlambat. Jika baris sebelumnya hilang pada respons baru, tandai selisih untuk pemeriksaan ulang. Jangan mengubahnya menjadi nol secara otomatis.
5. Jika terjadi timeout atau pembatasan laju, ikuti petunjuk waktu tunggu penyedia bila ada. Gunakan jeda bertambah dengan variasi acak dan batas upaya. Untuk izin dicabut, hentikan percobaan berulang, beri tahu pemilik lewat status integrasi, lalu validasi ulang akses.
6. Pertahankan hasil lengkap terakhir jika satu halaman gagal. Usulan status terlambat setelah 60 menit tanpa penerbitan harian lengkap. Kegagalan akses dan hasil parsial langsung menahan saran. Kegagalan reach saja menahan penilaian fatigue yang bergantung padanya. Tandai laba sementara bila data biaya ikut terdampak.
7. Kirim notifikasi internal setelah commit agar layar aktif mengambil data terbaru. Pengguna yang menekan refresh membaca cache server. Browser tidak memanggil Meta langsung.

### Atribusi yang harus dibuktikan

Periksa URL dan contoh order yang sudah ada. Bila kolom bebas, usulan untuk tautan baru adalah utm_source sebagai sumber, utm_medium sebagai paid_social, utm_campaign untuk ID kampanye, utm_term untuk ID ad set dan utm_content untuk ID iklan. Jangan mengasumsikan Scalev selalu meneruskan semua field.

- Periksa rantai landing page → intent → order → paid dengan ID stabil. Gunakan bukti waktu klik tepercaya untuk aturan klik berbayar terakhir dalam tujuh hari sebelum order. Usulan batas pembayaran adalah tujuh hari sejak order. Untuk kelompok tanggal klik, rentang dapat membutuhkan hingga 14 hari agar matang.
- Jika hanya UTM checkout tersedia, beri label atribusi checkout. Jangan menciptakan waktu klik. Tahan keputusan per iklan bila bukti tidak memadai. Bedakan sumber organik, tidak diketahui, tidak cocok dan ambigu.
- Agregasikan belanja per iklan dan hari serta penjualan per order secara terpisah sebelum menggabungkan hasil. Jangan mengalikan spend dengan jumlah item atau pesan. Pendapatan keuangan mengikuti paid dan refund. Analisis keputusan mengikuti kelompok klik.

## 6. Uji penerimaan untuk Hermes

| ID | Uji | Hasil yang diperlukan |
|---|---|---|
| H01 | Token baca dan akun pilihan | Identitas sesuai, akun di luar cakupan ditolak, tidak ada operasi modifikasi iklan |
| H02 | Bandingkan tujuh hari tutup | Samakan akun, zona, mata uang, tingkat, filter dan waktu ekstraksi. Spend cocok sampai presisi sumber. Impresi dan klik cocok setelah pembaruan stabil. Selisih belum selesai memblokir kelulusan |
| H03 | Iklan tanpa order dan iklan dihentikan | Keduanya tetap menyumbang biaya pada hari yang relevan |
| H04 | Ambil dua kali dan koreksi satu nominal | Total tetap saat diulang. Koreksi mengganti satu baris dan meninggalkan audit |
| H05 | Halaman kedua gagal, token dicabut atau kuota habis | Status akurat, snapshot lengkap tetap tersedia, rekomendasi terkait ditahan, tidak ada loop permintaan |
| H06 | Tujuh hari dan dua tingkat agregasi | Reach dan frequency sesuai respons periode. Belanja tidak naik saat melihat tingkat lain |
| H07 | Order dengan ID, tanpa ID, ambigu dan dibantu WA | Satu penjualan per order, kelompok tanpa atribusi terlihat, tidak ada join berdasarkan nama |
| H08 | Impor darurat CSV lalu API pulih | Ada persetujuan dan jejak sumber. Angka Meta menggantikan cakupan yang sama tanpa penjumlahan |
| H09 | Hitungan simulasi | Spend Rp300.000, 20.000 impresi, 400 klik tautan, 6 paid, penjualan bersih teratribusi Rp600.000 menghasilkan CTR 2%, CPC Rp750, CPM Rp15.000, CPA Rp50.000 dan ROAS 2,00× |
| H10 | Periksa keamanan dan pemulihan | Token tidak muncul di browser, Git, log atau ekspor. Rotasi dan pemulihan teruji tanpa merusak data Scalev |

Gunakan simulasi untuk kegagalan dan pencabutan token. Jangan mencabut kredensial aktif hanya untuk pengujian. Bukti uji harus membedakan pengujian sintetis dari angka aktual Ads Manager.

## 7. Serah terima dan rollback

Jika sinkronisasi menyebabkan hasil salah, hentikan penjadwal Meta, tahan publikasi dan rekomendasi terkait, pulihkan snapshot lengkap terakhir, lalu isolasi rentang bermasalah. Biarkan pesanan, CRM dan WooWa yang sehat tetap berjalan. Setelah perbaikan, ulangi satu hari, tujuh hari dan periode tertinggal sebelum mengaktifkan kembali.

Untuk rotasi, pasang rahasia pengganti di penyimpanan server, uji satu permintaan baca, alihkan referensi secara terkontrol dan pastikan satu sinkron lengkap berhasil. Penonaktifan rahasia lama mengikuti kewenangan pemilik. Catat penanggung jawab dan jadwal pemeriksaan berikutnya.

Isi daftar berikut setelah pekerjaan selesai.

- [ ] Versi Graph API, lingkungan, ID akun tersamarkan, zona waktu, mata uang dan pihak pemilik akses.
- [ ] Lokasi kode, migrasi, konfigurasi contoh, perintah tes, sinkron manual, jeda dan pemulihan yang sudah diuji.
- [ ] Tanggal histori, waktu sinkron terakhir, jumlah halaman dan baris, cakupan atribusi serta data yang belum tersedia.
- [ ] Hasil H01–H10, bukti tujuh hari, selisih dan penyelesaiannya, status siap atau tertahan.
- [ ] Bukti bahwa tidak ada perubahan anggaran atau publikasi iklan dan tidak ada rahasia dalam artefak.

### Dokumentasi resmi yang perlu dicek ulang saat pemasangan

- [Meta Ads Insights dan izin baca](https://developers.facebook.com/docs/marketing-api/insights/)
- [Parameter, level dan field laporan](https://developers.facebook.com/docs/graph-api/reference/adaccount/insights/)
- [Otorisasi aplikasi](https://developers.facebook.com/docs/marketing-api/overview/authorization/) dan [identitas akun](https://developers.facebook.com/docs/marketing-api/reference/ad-account/)
- [Scalev Web Analytics](https://dev.scalev.com/docs/web-analytics) dan [pendapatan per sumber](https://dev.scalev.com/docs/web-analytics-journeys-and-revenue)
