# PRD frontend NgajiGaes

Versi 1.2 • 15 Desember 2026 • Spesifikasi implementasi untuk Claude dan tim frontend

Dokumen pendamping [PRD bisnis](PRD-NgajiGaes.md), [model data](ERD-NgajiGaes.md) dan [brief integrasi Meta](BRIEF-HERMES-META-ADS.md). Rute, tata letak, ukuran dan kontrak respons di sini merupakan usulan implementasi. Angka pada contoh layar adalah data sintetis. Belum ada aplikasi atau endpoint internal yang berjalan.

## 1. Hasil yang diharapkan

Pemilik membuka satu halaman untuk menjawab tiga pertanyaan. Berapa omzet yang benar-benar lunas? Berapa yang masih diperlukan untuk mencapai target? Tindakan mana yang harus dilakukan sekarang? Setiap angka bisa dibuka sampai ke baris pembentuknya sesuai hak akses.

- **Pemilik** dapat menemukan selisih target dan dua penyebab utama dalam uji dua menit, menyunting alur tanpa kode dan meninjau keputusan iklan.
- **Marketing** dapat membandingkan belanja Meta dengan pembelian teratribusi di Scalev, melihat iklan tanpa order dan membedakan masalah materi dari masalah checkout.
- **CS** dapat bekerja dari daftar tugas atau diagram, mengecek status bayar, memahami mengapa pesan dibatalkan dan menangani permintaan berhenti.
- **Keuangan** dapat mencocokkan pembayaran, biaya, refund dan pencairan. **Pengamat** hanya melihat agregat yang diberikan.

Prioritas pertama adalah alur masuk → ringkasan → bukti transaksi → detail iklan. Sesudah itu selesaikan keuangan, target, katalog dan eksperimen. Tahap berikutnya meliputi CRM, editor visual, simulasi dan pengiriman terkontrol. Meta Ads Insights baca saja merupakan syarat laporan iklan lengkap.

## 2. Navigasi dan hak akses

Gunakan navigasi kiri pada desktop dan menu ringkas pada ponsel. Header menampilkan toko, periode, pembanding, status sumber dan akun aktif. Buka halaman awal berdasarkan peran. Tautan langsung harus melalui pemeriksaan izin server.

| ID | Rute | Tampilan dan tindakan utama | Pengguna utama |
|---|---|---|---|
| FE01 | /masuk | Login, MFA bila diminta, sesi kedaluwarsa, kembali ke halaman semula | Semua |
| FE02 | /ringkasan | Target, tren, angka utama, kendala dan tugas prioritas | Pemilik, agregat sesuai izin |
| FE03 | /keuangan | Laba rugi, biaya, pencairan, rekonsiliasi | Pemilik, keuangan |
| FE04 | /target | Pilih bulan, atur omzet dan pagu, lihat riwayat perubahan | Pemilik, pembaca berizin |
| FE05 | /produk dan /produk/:id | Kesiapan, status jual, HPP, bundel, tes, kontribusi | Pemilik, marketing, keuangan sesuai kolom |
| FE06 | /eksperimen/:id | Hipotesis, anggaran, materi, hasil, keputusan | Pemilik, marketing |
| FE07 | /iklan dan /iklan/:id | Akun → kampanye → ad set → iklan, atribusi, keputusan | Pemilik, marketing, keuangan sesuai izin |
| FE08 | /kontak dan /kontak/:id | Riwayat, izin, pembelian dan tugas per kontak | Pemilik, CS yang ditugaskan |
| FE09 | /pipeline/:id/editor | Susun diagram, validasi, simulasi, revisi dan aktivasi | Pemilik, penyunting draf yang ditunjuk |
| FE10 | /pipeline/:id/pantau dan /tugas | Posisi peluang, jalur aktual, tenggat, penugasan | Pemilik, CS sesuai cakupan |
| FE11 | /broadcast | Segmen, template, persetujuan, jadwal dan hasil | Pemilik, CS untuk draf |
| FE12 | /data | Pilih tabel, kolom, filter, tampilan tersimpan dan ekspor | Sesuai izin data |
| FE13 | /pengaturan | Tim, WooWa, Scalev, Meta, kesehatan sinkron, audit | Pemilik, petugas sesuai izin |

**Batas akses.** CS tidak bisa mengubah status pembayaran atau mengambil semua nomor. Marketing melihat kontak tersamarkan dan kontribusi produk sesuai kewenangan. Keuangan tidak dapat mengaktifkan alur. Pengamat tidak menerima data mentah. Sembunyikan tindakan terlarang dan tampilkan alasan ketika tindakan yang biasanya tersedia sedang ditahan. Tolak URL API, tautan detail dan ekspor yang melampaui cakupan di server.

## 3. Tata letak dan perilaku bersama

### Arah visual

**Pembaruan setelah persetujuan prototipe.** Ikuti [brief desain](BRIEF-DESIGN.md), [CSS prototipe](prototype/src/theme.css) dan gambar acuan untuk seluruh detail visual. Gunakan DM Sans untuk isi, Fraunces untuk judul, latar #F6F8F7 dan aksi utama #066552. Sidebar desktop lebar memakai 220 piksel, menyempit ke 199 piksel pada 1101–1280, dan menjadi menu lipat pada lebar 1100 atau kurang. Di ponsel pertahankan empat KPI dalam susunan 2 × 2 dan tumpuk panel lain.

- Sediakan target sentuh 44 piksel, fokus keyboard yang terlihat, urutan tab alami, label pembaca layar dan alternatif tabel untuk grafik. Hormati pengurangan gerakan. Kanvas bisa digeser dalam batas wadahnya.
- Format Indonesia. Tampilkan Rp3.200.000, 46,67%, 2,00× dan 15 Des 2026 · 09.30 WIB. Ringkasan boleh memakai Rp3,2 jt jika nominal penuh dapat dibuka lewat fokus atau ketuk. Tanggal transaksi memakai WIB. Statistik iklan menampilkan zona waktu akun.

### Filter dan penelusuran

- Simpan filter nonpribadi yang dapat dibagikan pada URL, termasuk periode, toko, SKU, kanal, tingkat iklan dan pembanding. Jangan menaruh nomor, nama pelanggan, token, tautan pemulihan atau syarat yang memuat data pribadi di URL.
- Gunakan ID stabil. Pilihan induk membatasi pilihan anak. Ganti akun berarti mereset kampanye dan iklan yang tidak lagi valid. Beri tahu pengguna filter mana yang dilepas.
- Pilihan awal bulan berjalan hingga kemarin untuk laju target. Angka hari ini dipisah dan dilabeli sementara. Jika tanggal satu, tampilkan hari ini secara terpisah dan kosongkan proyeksi sampai satu hari penuh tersedia.
- Klik KPI membuka rumus, cakupan, waktu pengambilan, jumlah baris dan daftar terkait. Kembali memulihkan filter, urutan, halaman dan posisi gulir. Jika data berubah, tampilkan revisi yang sedang dibaca dan tawarkan pembaruan.
- Muat baris bertahap dengan paginasi server. Nilai total berasal dari keseluruhan hasil terfilter. Ekspor harus menggunakan cakupan dan revisi yang sama atau menjelaskan perubahan sebelum membuat file.

## 4. FE02 • Ringkasan pemilik

Contoh simulasi pada akhir hari ke-15 dari bulan 30 hari. Tampilan ini tidak mengambil data nyata.

```text
NgajiGaes   /   Ringkasan       Semua toko     Bulan ini     Bandingkan
Scalev • Langsung 09.31       Meta • 09.00       WooWa • Terhubung

Omzet lunas sampai kemarin                 Tertinggal Rp3.000.000
Rp42.000.000 / Rp90.000.000                Perlu Rp3.200.000 per hari
[ Grafik kumulatif aktual vs target ]      Proyeksi Rp84.000.000
[ Aktual 46,67%  ·  Target saat ini 50% ]  Lihat kontribusi produk →

Hari ini • Sementara    Order lunas    Belanja Meta    Laba operasional
[ nilai per periode dilengkapi label dan waktu sumber masing-masing ]

Perlu ditangani                           PIC             Aksi
Tagihan melewati batas tindak lanjut       Tim CS          Buka tugas
Belanja iklan belum teralokasi             Marketing       Periksa pemetaan
HPP produk belum terisi                    Keuangan        Lengkapi biaya
```

1. Baris pertama menampilkan status dan waktu masing-masing sumber. Tekan untuk mengetahui cakupan, kesalahan dan waktu sukses terakhir. Jangan menampilkan semua data sebagai real-time jika hanya Scalev yang berubah.
2. Grafik menunjukkan garis target, aktual sampai hari selesai dan proyeksi putus-putus. Buka tabel tanggal untuk melihat target harian, nominal, selisih serta order. Jika filter hari tidak mewakili satu bulan, gunakan bulan terpilih eksplisit pada panel target.
3. KPI periode aktif meliputi omzet paid, jumlah order lunas unik, nilai rata-rata, belanja aktual, kontribusi setelah iklan, laba operasional dan MER sesuai peran. Tampilkan pembanding dengan lama periode yang sama. Pendapatan tambahan dari WA tidak dijumlahkan lagi.
4. Bagian bawah menampilkan prospek teridentifikasi → checkout → order → lunas → pembelian ulang, produk siap atau sedang diuji, dan peringkat unit atau kontribusi. Cantumkan penyebut dan cakupan funnel. Tahap yang tidak direkam diberi label “Belum dilacak”.
5. Tampilkan tiga tugas teratas menurut urgensi, dampak dan tenggat. Setiap baris punya alasan, pemilik dan tindakan. Pengguna dapat membuka seluruh tugas. Jangan menerbitkan tindakan eksternal saat kartu ditekan.

**Kondisi khusus.** Jika biaya Meta tertunda, biarkan nilai terakhir terlihat dengan waktunya. Labeli laba sementara, tunjukkan komponen yang tertinggal dan tahan rekomendasi. Jika target belum ada, pemilik melihat tombol Atur target. Pengguna lain melihat “Target belum ditetapkan”.

## 5. FE03–FE06 • Keuangan, target dan portofolio

| Layar | Yang terlihat | Tindakan dan validasi |
|---|---|---|
| Laba rugi | Order dibuat, paid, refund, bersih, HPP, laba kotor, biaya variabel, spend, kontribusi dan laba operasional | Buka bukti per baris dan daftar komponen kosong. HPP nol perlu konfirmasi. Cegah pengurangan fee berulang |
| Biaya dan pagu | Pagu bulanan, budget konfigurasi bila tersedia, pengeluaran aktual, dana tes terikat dan sisa | Top-up dipisah dari beban. Form biaya memerlukan jenis, tanggal, jumlah, sumber dan referensi |
| Dana dan rekonsiliasi | Paid, settled, tersedia, diajukan, masuk bank, selisih | Cocokkan pencairan dengan transaksi dan potongan. Simpan alasan, pemeriksa serta bukti. Saldo tidak dijumlahkan lintas hari |
| Target | Bulan, toko, dasar paid atau bersih, target nominal, bobot dan pagu | Validasi target positif dan bobot 100%. Pratinjau sebelum menyimpan, alasan revisi dan perbandingan versi. Hindari penghitungan induk dan anak bersamaan |
| Produk | Filter Siap diuji, Sedang diuji, Aktif, Ditunda dan Arsip. Tabel SKU, HPP, harga, akses, PIC dan kontribusi | Detail berisi cek kesiapan, riwayat biaya, komponen bundel, aturan tawaran, pembagian belanja dan riwayat tes. Status aktif dan tes dapat bersamaan |
| Eksperimen | Hipotesis, variabel, materi yang diuji, tanggal mulai, pagu, batas rugi, minimum bukti dan hasil | Tampilkan dana tersedia setelah komitmen. Cegah reservasi ganda. Catat lolos, iterasi, berhenti atau bukti kurang beserta alasan |

**Target.** Saat target terlampaui, tampilkan persentase aktual dan kebutuhan harian nol. Setelah hari terakhir, tampilkan hasil final. Biarkan proyeksi kosong jika tidak ada hari selesai. Tampilkan jumlah order yang dibutuhkan hanya jika nilai rata-rata order positif. Gunakan pembulatan ke atas.

## 6. FE07 • Iklan dan keputusan budget

```text
Iklan    /    Akun terpilih    /    Kampanye    /    Ad set    /    Iklan
Periode matang 7 hari  ·  Bandingkan 7 hari sebelumnya  ·  Zona akun WIB
Meta terakhir 09.00   |   Scalev langsung   |   Lihat cakupan atribusi

Iklan       Belanja       Klik tautan    Paid   CPA paid       ROAS internal
Materi A    Rp300.000            400       6    Rp50.000              2,00×
Materi B    Rp200.000            180       0    Belum ada paid         0,00×
Total       Rp500.000            580       6    Rp83.333              1,20×

Pilih iklan → Tren → Bukti pemicu → Order terkait → Catat keputusan
```

Contoh mengasumsikan penjualan bersih teratribusi Rp600.000, periode matang dan cakupan lengkap. Rasio nol hanya sah jika data lengkap dan penyebut positif. Bila belum terukur, gunakan simbol “—” disertai alasan.

- Tabel bertingkat memakai identitas Meta. Tampilkan nama dan ID yang dapat disalin, belanja, impresi, klik tautan, CTR tautan, CPC tautan, CPM, reach, frequency, paid, CPA paid, ROAS internal, kontribusi dan status evaluasi. Bekukan nama saat tabel digeser. Simpan pilihan kolom tiap pengguna.
- Di ponsel, tampilkan nama, belanja, paid, CPA dan status. Tekan baris untuk membuka seluruh metrik, tren dan penjelasan. Sediakan pemilih tingkat yang dapat digunakan tanpa gerakan seret.
- Tandai kelompok waktu yang digunakan. Pendapatan laporan mengikuti tanggal bayar dan refund. Penilaian iklan menggunakan kelompok tanggal klik yang matang sesuai PRD utama bagian 16. Tampilkan pemisahan “Teratribusi”, “Belum cocok”, “Ambigu”, “UTM checkout saja” dan “Organik”. Jangan menyebut UTM checkout sebagai waktu klik.
- Ambil reach dan frequency untuk tingkat dan periode yang dipilih. Jangan menjumlahkan reach harian. Jika filter SKU tidak dapat diterapkan ke jangkauan dengan tepat, tampilkan alasan. Materi tanpa identitas terverifikasi hanya dianalisis pada tingkat iklan.
- Panel keputusan membuka tren dua periode, nilai ambang, bukti data yang kurang, sisa pagu, keuntungan per order, tanggal perubahan terakhir, versi aturan dan peninjauan berikutnya. Tampilkan indikasi fatigue sebagai hipotesis beserta kemungkinan perubahan audiens atau penempatan.
- Urutan penanganan mengikuti PRD bagian 17. Peringatan pagu tetap terlihat saat data belum matang. Status lain meliputi data tertunda, turunkan, uji materi, naikkan dan pertahankan. Angka ambang berasal dari server. Frontend tidak menghitung aturan kedua.
- Tombol yang tersedia adalah **Catat keputusan**, **Buat tugas** dan **Buka Ads Manager** bila ada tautan resmi yang tervalidasi. Form keputusan mencatat setuju, tolak atau tunda, alasan, PIC dan jadwal. Bedakan keputusan dari perubahan yang sudah dilaksanakan. Tidak ada tombol untuk mengubah budget melalui Meta.

## 7. FE08 dan FE10 • Kontak, tugas dan pemantauan

- Daftar kontak dapat dicari berdasarkan nama, order atau nomor sesuai izin. Detail menampilkan produk yang dimiliki termasuk bundel, order asal, pembelian ulang, belanja bersih historis, awal cakupan, PIC dan riwayat komunikasi.
- Tampilkan izin menurut tujuan, waktu, bukti dan status. **Hentikan pesan** harus mudah dijangkau CS. Perbarui status setelah server mengonfirmasi penghentian. Bila gagal, tampilkan peringatan menetap dan jalur eskalasi. Jangan menampilkan sukses lokal palsu.
- Antrean Tugas saya diurutkan menurut jatuh tempo. Filter terlambat, menunggu balasan, konflik, belum ditugaskan dan selesai. Penugasan massal menampilkan jumlah yang akan berubah dan hasil per baris.
- Mode Pantau memakai diagram versi terpilih. Setiap blok menampilkan jumlah peluang aktif, waktu tunggu dan kegagalan. Setiap cabang menampilkan jumlah yang melaluinya dalam periode. Sediakan definisi penyebut. Jumlah lintasan tidak boleh ditampilkan sebagai kontak unik.
- Klik blok membuka daftar peluang, status kontak, pemicu, waktu masuk, waktu eksekusi berikutnya dan alasan tertahan. Klik peluang menyorot jalur dan riwayat. CS dapat memperbarui tahap manual yang valid dengan alasan. Status lunas hanya berubah lewat bukti pembayaran.
- Tampilkan mode daftar sebagai alternatif kanvas. Pengguna dapat memilih versi lama ketika pelanggan masih berjalan di versi tersebut. Bedakan jumlah tertunda, selesai, batal dan gagal.

## 8. FE09 • Editor pipeline visual

Editor dan Pantau menggunakan definisi alur yang sama. Gunakan [contoh diagram yang dapat diedit](Pipeline-NgajiGaes.drawio) dan aturan PRD bagian 07–12 sebagai acuan. Diagram di bawah menunjukkan satu kondisi setelah timer. Pemeriksaan wajib juga berjalan selama pengguna menunggu.

```mermaid
flowchart TD
    A[Order dibuat di Scalev] --> B[Tunggu 60 menit]
    B --> C{Status bayar terkini}
    C -->|Lunas| D[Batalkan pengingat]
    D --> E[Evaluasi tawaran lanjutan]
    C -->|Belum lunas| F{Tagihan dan izin valid}
    C -->|Tidak pasti| G[Tahan dan periksa ulang]
    F -->|Ya| H[Antrekan WooWa]
    F -->|Tidak| I[Selesai tanpa pesan]
    F -->|Tidak pasti| G
```

### Susunan layar editor

```text
Pengingat bayar  /  Draf v3     Tersimpan 09.31    Simulasi    Tinjau versi
Blok                 Kanvas alur                         Properti terpilih
+ Pemicu             [Order dibuat]                      Tunggu
+ Kondisi                   ↓                            Nilai        60
+ Tunggu             [Tunggu 60 menit]                   Satuan    menit
+ Pesan WooWa               ↓                            Mulai dari order
+ Tugas CS           <Sudah lunas?>                      Jika lunas, batal
+ Ubah tahap           ↙    ↓    ↘                       [Simpan perubahan]
+ Penawaran
+ Akhir              −  100%  +  Sesuaikan               0 masalah
```

### Interaksi wajib

1. **Buat atau salin.** Pilih toko, produk, nama, tujuan dan pemicu. Sediakan contoh pemulihan checkout, pengingat bayar, upsell, cross-sell serta kanvas kosong. Salinan selalu berupa draf tanpa penerima aktif.
2. **Atur blok.** Seret atau tekan Tambah. Hubungkan titik keluaran dengan blok tujuan, atau pilih tujuan dari daftar. Ubah nama, pindah, sisipkan pada garis, duplikat, putuskan koneksi, hapus, urungkan dan ulangi. Penghapusan menjelaskan dampak pada jalur.
3. **Isi properti.** Kondisi mendukung produk, status, jumlah, kepemilikan, izin, tag dan DAN/ATAU. Timer memakai waktu acuan, durasi, satuan, tenggat dan langkah jika habis. Pesan memerlukan pengirim, tujuan, template versi tertentu dan variabel. Tugas memerlukan PIC dan batas waktu. Blok penawaran memilih SKU asal, tujuan dan prioritas.
4. **Simpan.** Simpan otomatis posisi, blok, konfigurasi serta garis ke draf. Status Menyimpan, Tersimpan atau Gagal disimpan harus akurat. Jika revisi sudah berubah di perangkat lain, tampilkan konflik dengan pilihan muat versi terbaru atau simpan salinan. Jangan menimpa diam-diam.
5. **Validasi.** Sorot kesalahan dan arahkan fokus ke blok terkait. Tolak aktivasi pemicu ganda, siklus, cabang tanpa tujuan, timer tanpa tenggat, blok yatim, variabel wajib yang kosong dan penawaran yang tidak valid. Setiap jalur berakhir atau punya batas tunggu.
6. **Simulasikan.** Pakai profil sintetis dan jam virtual. Perlihatkan jalur yang dilalui, cabang yang dilewati, pesan contoh, tugas, jeda dan alasan blokir. Uji bayar sebelum timer, STOP, data belum pasti dan pembelian produk tujuan. Tidak ada pesan nyata atau perubahan CRM selama simulasi.
7. **Tinjau dan aktifkan.** Perlihatkan versi lama dan baru, perubahan syarat, jadwal, pengirim, jumlah peserta aktif di versi lama dan hasil validasi. Pemilik mengaktifkan versi terkunci. Peserta lama tetap memakai versi semula. Kembalikan versi untuk pemicu baru tanpa menghidupkan pekerjaan yang batal.
8. **Jeda dan hentikan.** Tampilkan konfirmasi yang membedakan jeda, lanjut dan pembatalan permanen pekerjaan tersisa. Pembayaran dan pencabutan izin diproses selama jeda. Saat lanjut, periksa kembali izin, masa berlaku dan data terbaru.

**Ponsel dan aksesibilitas.** Tampilkan diagram yang dapat digeser, tombol Sesuaikan, navigator langkah dan editor properti layar penuh. Setiap tindakan tersedia lewat daftar dan keyboard, termasuk menyambung cabang. Sediakan label kondisi dalam teks, fokus kembali ke blok yang diedit dan pesan kesalahan yang dapat dibaca pembaca layar.

## 9. FE11–FE13 • Broadcast, data dan pengaturan

**Broadcast WooWa Eco.** Urutan layar adalah tujuan → segmen → periksa audiens → template → jadwal → persetujuan → hasil. Sediakan jenis sekali kirim dan tautan menuju editor untuk alur otomatis.

- Sebelum persetujuan tampilkan jumlah unik dari daftar awal, duplikat, izin kosong, opt-out, produk sudah dimiliki, batas frekuensi, kontak tak valid dan calon akhir. Gunakan satu alasan utama per pengecualian supaya jumlah cocok. Buka contoh tersamarkan sesuai izin.
- Pratinjau isi untuk beberapa kondisi data, penanganan nama kosong dan tautan yang kedaluwarsa. Uji internal hanya ke daftar nomor yang disetujui. Bedakan Simulasi, Uji internal dan Produksi pada judul, tombol serta konfirmasi akhir.
- Bekukan calon penerima dan versi saat disetujui. Setelah ada perubahan, minta persetujuan baru. Pada eksekusi ulangi pemeriksaan izin, pembayaran, produk, koneksi, prioritas serta batas frekuensi. Tombol henti tersedia untuk petugas berwenang.
- Bedakan terjadwal, masuk antrean, diterima penyedia, sampai, dibaca, dibalas, diblokir, gagal dan belum diketahui. Sembunyikan metrik yang tidak didukung atau beri label “Bukti tidak tersedia”. Jangan menawarkan kirim ulang saat hasil masih ambigu.

**Penjelajah Data.** Pilih order, pelanggan, pesan, tugas, biaya atau iklan. Sediakan kombinasi filter DAN/ATAU, pemilih kolom, urut, simpan tampilan pribadi dan ekspor CSV. Pratinjau ekspor menampilkan cakupan, jumlah baris, kolom disamarkan dan waktu data. Tautan unduhan berumur terbatas dan diperiksa ulang hak aksesnya.

**Pengaturan.** Tampilkan tiga baris koneksi dengan nama akun tersamarkan, cakupan toko, status akses, sinkron terakhir, periode lengkap, masalah dan pemilik tindakan. Meta memperlihatkan waktu pengambilan harian dan laporan rentang secara terpisah. WooWa menampilkan sesi dan status pengirim bila terverifikasi. Scalev menampilkan kesehatan penerimaan event serta rekonsiliasi. Tidak ada nilai token, header atau tautan privat di layar. Koneksi yang membutuhkan rotasi mengarahkan pemilik ke prosedur server.

## 10. Kontrak data antara frontend dan backend

Nama rute di bawah adalah usulan API internal. Frontend hanya mengakses server aplikasi. Jangan memanggil layanan eksternal langsung dari browser. Semua endpoint memvalidasi pengguna, peran, toko dan cakupan data.

| Metode dan rute usulan | Kontrak minimum |
|---|---|
| GET /api/v1/me | Peran, izin per aksi, toko yang dapat dilihat, cakupan produk dan preferensi |
| GET /api/v1/overview | Filter efektif, ringkasan, target, grafik, antrean tindakan, status per sumber dan tautan ke detail |
| GET /api/v1/orders dan /api/v1/finance | Status, waktu bayar, refund, biaya, sumber nilai, kelengkapan, total seluruh hasil dan cursor |
| GET /api/v1/targets dan PUT /api/v1/targets/{id} | Bulan, cakupan, basis, nilai, pagu, bobot, alasan dan revisi. POST /api/v1/targets untuk membuat |
| GET /api/v1/products dan /api/v1/experiments | Status produk, tes terbuka, belanja, PIC dan bukti kesiapan. POST untuk membuat, PATCH pada ID untuk revisi yang diizinkan |
| GET /api/v1/ads/insights | Level, ID induk, tanggal, pembanding, waktu sumber, cakupan atribusi, kematangan, metrik dan daftar alasan rekomendasi ditahan |
| POST /api/v1/decisions | ID saran, versi, pilihan, alasan, PIC dan jadwal. Hanya mencatat keputusan internal |
| GET /api/v1/contacts/{id} dan /api/v1/tasks | Riwayat sesuai izin dan tugas. POST /api/v1/contacts/{id}/opt-out untuk penghentian. PATCH /api/v1/tasks/{id} untuk perubahan |
| GET /api/v1/pipelines/{id} dan PUT /api/v1/pipelines/{id}/draft | Versi, cakupan, blok, posisi, konfigurasi, garis, port dan revisi. POST /api/v1/pipelines untuk membuat |
| POST /api/v1/pipelines/{id}/{action} | Pilihan validate, simulate, activate, pause, resume, cancel atau rollback. Sertakan revisi dan alasan bila sensitif |
| GET /api/v1/pipelines/{id}/monitor | Versi, jumlah peluang, waktu tunggu, cabang, kesalahan dan cursor daftar peserta per blok |
| POST /api/v1/broadcasts/{id}/{action} | Preview, approve, schedule, pause atau cancel. Respons mencakup versi, hasil dan status pekerjaan. POST /api/v1/broadcasts membuat draf |
| GET /api/v1/integrations dan /api/v1/events | Kesehatan konektor dan aliran SSE. Pesan perubahan memuat revisi toko dan jenis data, tanpa PII |
| GET /api/v1/data dan POST /api/v1/exports | Filter, kolom, cursor dan ID snapshot. Ekspor mengembalikan ID pekerjaan dan jumlah baris yang diizinkan |

Contoh respons minimal untuk menunjukkan perbedaan waktu sumber. Gunakan nominal uang sebagai string desimal dan ID sebagai string. Semua waktu memiliki offset.

```json
{
  "revision": "demo-128",
  "scope": {"store_id": "demo", "timezone": "Asia/Jakarta", "currency": "IDR"},
  "as_of": "2026-12-15T09:31:00+07:00",
  "sources": {
    "scalev": {"status": "live", "last_success_at": "2026-12-15T09:31:00+07:00"},
    "meta": {"status": "stale", "last_success_at": "2026-12-15T08:00:00+07:00"},
    "woowa": {"status": "connected"}
  },
  "metrics": {
    "paid_revenue": {"value": "42000000", "state": "complete"},
    "ad_spend": {"value": "500000", "state": "stale"},
    "operating_profit": {"value": null, "state": "incomplete"}
  },
  "recommendations": {"enabled": false, "reasons": ["META_STALE"]},
  "permissions": ["overview.read", "orders.read"]
}
```

Contoh isi draf satu alur manual minimal. ID di browser adalah kunci stabil yang dipetakan ke UUID internal ketika disimpan. Tambahkan kondisi dengan port yes, no dan unknown saat diperlukan. Posisi tidak menentukan urutan.

```json
{
  "revision": 3,
  "mode": "simulation",
  "steps": [
    {"step_key": "start", "kind": "trigger", "label": "Order masuk", "x": 40, "y": 80, "config": {"event": "order.created"}},
    {"step_key": "review", "kind": "task", "label": "Periksa order", "x": 320, "y": 80, "config": {"assignee_id": "demo-cs", "due_minutes": 30}},
    {"step_key": "finish", "kind": "end", "label": "Selesai", "x": 600, "y": 80, "config": {}}
  ],
  "edges": [
    {"from": "start", "to": "review", "port": "next"},
    {"from": "review", "to": "finish", "port": "next"}
  ]
}
```

Gunakan pemeriksaan revisi untuk perubahan draf dan target. Kirim kunci idempotensi pada aktivasi, persetujuan, ekspor, simulasi berbiaya atau pekerjaan berdampak. Cegah klik ganda dan tunggu konfirmasi server. Bila koneksi terputus saat submit, cari status pekerjaan sebelum mencoba ulang.

## 11. Kondisi layar dan kecepatan

| Keadaan | Tampilan dan pemulihan |
|---|---|
| Memuat pertama | Placeholder mengikuti bentuk konten. Jangan menampilkan Rp0 selama permintaan berlangsung |
| Kosong terverifikasi | Jelaskan periode kosong, sediakan Atur ulang filter. Nol hanya untuk cakupan lengkap |
| Belum terhubung | Tampilkan sumber yang dibutuhkan dan akses pengaturan bagi pemilik |
| Pembaruan diterima | SSE memicu pengambilan ulang panel terdampak. Pertahankan fokus, scroll dan input. Jangan pindahkan baris yang sedang diedit tanpa pemberitahuan |
| SSE terputus | Setelah dua sinyal 15 detik terlewat, tandai tertunda dan periksa server setiap 30 detik. Saat pulih, kejar revisi atau minta snapshot baru |
| Meta tertunda atau gagal | Setelah 60 menit tanpa sinkron harian lengkap, atau langsung saat gagal akses atau parsial, tampilkan peringatan dan waktu terakhir. Jika hanya reach gagal, tahan analisis yang membutuhkan reach |
| Tidak memiliki izin | 401 meminta masuk ulang, 403 menampilkan batas akses. Bersihkan cache data sensitif saat sesi atau cakupan berubah |
| Konflik atau kesalahan input | 409 menawarkan muat ulang atau simpan salinan. 422 menyorot field atau blok terkait dan mempertahankan input |
| Batas laju atau server gagal | 429 mengikuti waktu tunggu yang disediakan server. Pada 5xx tampilkan waktu data terakhir dan Coba lagi. Jangan mengulang mutasi tanpa verifikasi |

Target uji aplikasi mengikuti PRD utama. Minimal 95 dari 100 perubahan Scalev valid terlihat dalam 10 detik sejak diterima server pada layar aktif. Untuk 100.000 order simulasi dan 10 pengguna bersamaan, 95% permintaan ringkasan selesai dalam 3 detik. Ukur waktu respons API dan waktu tampil browser secara terpisah.

## 12. Daftar uji penerimaan frontend

| Kasus | Hasil yang harus dapat diperlihatkan |
|---|---|
| F01 • Pemilik membuka ringkasan | Menemukan gap, kebutuhan harian, penyebab dan bukti transaksi dalam dua menit |
| F02 • Klik 24 order dengan beberapa item | Muncul 24 ID unik. Ekspor sesuai cakupan. Kembali mempertahankan filter dan posisi |
| F03 • Target Rp90 juta, aktual Rp42 juta di hari 15/30 | 46,67%, tertinggal Rp3 juta, perlu Rp3,2 juta per hari. Akhir bulan aman dari pembagian nol |
| F04 • Paid lalu settled, refund lintas bulan | Pendapatan satu kali, dana berubah status, refund masuk pada bulan refund |
| F05 • Iklan A dan B pada contoh FE07 | Total Rp500 ribu, 6 paid, CPA Rp83.333, ROAS 1,20×. Iklan tanpa paid tetap terlihat |
| F06 • Meta gagal, Scalev menerima order | Omzet berubah tanpa refresh, waktu Meta tetap akurat, laba sementara dan kenaikan budget ditahan |
| F07 • Tingkat iklan berganti | Reach serta frekuensi sesuai tingkat dan periode, biaya tidak ganda. Atribusi ambigu ditandai |
| F08 • Produk aktif menguji materi | Tampil di kedua filter terkait, tanpa menghitung ulang biaya |
| F09 • Editor via keyboard dan sentuh | Dapat menyusun, menyimpan, membuka ulang, menyambung cabang dan memperbaiki kesalahan tanpa harus menyeret |
| F10 • Simulasi pembayaran dan STOP | Jalur benar disorot, pesan dibatalkan, tidak ada panggilan produksi atau perubahan CRM |
| F11 • Revisi 60 menit ke 90 menit | Versi lama dan baru terlihat di Pantau. Timer lama tidak berubah. Konflik edit tidak menimpa draf |
| F12 • Broadcast dan klik ganda | Jumlah calon sesuai alasan pengecualian. Hanya satu pekerjaan terbentuk. Status tak diketahui tidak ditandai sampai |
| F13 • CS membuka URL keuangan atau ekspor toko lain | Akses ditolak tanpa data sensitif di respons, penyimpanan atau cache |
| F14 • SSE putus dan tersambung kembali | Perubahan dikejar sekali, filter dan draf bertahan, indikator kembali sehat setelah berhasil |
| F15 • Layar 320, 390, 768, 1280 dan 1440 piksel | Tidak ada teks terpotong atau scroll horizontal seluruh halaman. Tabel dan kanvas tetap dapat digunakan |
| F16 • Data nol, null, sementara dan parsial | Keempat kondisi terlihat berbeda di kartu, grafik, tabel dan ekspor |

### Bukti yang diserahkan Claude ketika implementasi selesai

- Daftar layar dan interaksi yang bekerja, status integrasi per layar dan bagian yang masih menggunakan data sintetis.
- Bukti desktop dan ponsel, termasuk kondisi tertunda, satu simulasi pipeline dan satu penolakan akses.
- Hasil F01–F16 dengan status lulus, gagal atau belum diuji, serta perintah menjalankan dan menguji proyek yang benar-benar tersedia.
- Tidak ada rahasia di bundle, log atau penyimpanan browser. Mode demo diberi label jelas dan tidak dapat mengirim pesan, menerbitkan alur produksi atau mengubah iklan.
