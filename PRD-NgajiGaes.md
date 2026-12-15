# NgajiGaes | Dashboard marketing & CRM

Dokumen kebutuhan produk • Versi 1.2 • 15 Desember 2026 • Usulan untuk ditinjau

## 01. Keputusan harian pemilik bisnis

Setiap pagi, pemilik perlu tahu berapa omzet yang sudah dibayar, berapa laba yang tersisa, dan tindakan mana yang paling mendesak. Setiap angka harus bisa dibuka sampai ke transaksi, biaya, atau daftar pekerjaan yang membentuknya.

> Contoh simulasi • Setelah 15 dari 30 hari, omzet Rp42 juta dari target Rp90 juta. Tim tertinggal Rp3 juta dari laju target. Untuk mengejar sisanya, tim perlu Rp3,2 juta per hari. Sebelum menambah budget, cek pesanan tertunda dan margin tiap produk.

### Dari pertanyaan ke tindakan

| Pertanyaan | Bukti di layar | Tindakan yang tersedia |
|---|---|---|
| Target masih terkejar? | Realisasi, selisih, kebutuhan harian dan proyeksi | Buka kontribusi per produk atau kanal |
| Uang tersangkut di mana? | Checkout terhenti, tagihan terbuka, dana belum cair | Bagi tugas ke CS atau keuangan |
| Penjualan mana yang untung? | Nilai bersih, HPP, biaya, belanja iklan dan kontribusi | Periksa transaksi dan kelengkapan biaya |
| Iklan mana perlu perhatian? | Biaya per order lunas, tren klik, frekuensi dan konversi | Tinjau usulan budget atau ganti materi |
| Siapa layak ditawari lagi? | Riwayat beli, izin, penawaran aktif dan pesan terakhir | Tinjau segmen dan jadwal pengiriman |

### Ruang lingkup

Aplikasi web internal untuk NgajiGaes. Pemilik mengonfirmasi domain, VPS, webhook dan API key Scalev serta WooWa Eco. Transaksi Scalev memperbarui layar otomatis. Pemilik menyusun pipeline lewat diagram alur. Meta Ads Insights wajib terhubung untuk laporan iklan. Hermes menangani pemasangan akses baca.

Usulan awal memakai rupiah, waktu Asia/Jakarta dan produk digital sekali bayar. Nominal, jeda, target kecepatan dan ambang keputusan adalah parameter uji. Koneksi produksi belum diuji.

### Urutan membaca

Buka bagian 04–06 untuk integrasi real-time, 07–12 untuk editor dan alur CRM, 13–17 untuk keuangan serta iklan, 18–21 untuk rilis dan pengujian, lalu 22–27 untuk ERD dan referensi.

## 02. Pengguna, hak akses dan ritme kerja

Satu orang boleh memegang beberapa peran. Akses berlaku per toko, termasuk saat mencari, membuka tautan detail dan mengunduh data. Pemilik bisa membatasi akses ke produk atau penanggung jawab tertentu.

| Peran | Boleh melihat dan mengubah | Batas awal |
|---|---|---|
| Pemilik | Semua laporan, integrasi, target, batas iklan, editor dan aktivasi alur, persetujuan kampanye dan akses tim | Perubahan sensitif dicatat beserta alasan |
| Marketing | Performa iklan, biaya akuisisi, kontribusi produk, eksperimen, rekomendasi dan materi | Identitas pelanggan disamarkan. Tidak membuka kas atau mengirim WA |
| CS / CRM | Kontak yang ditugaskan, transaksi terkait, tugas, izin, catatan dan draf alur bila diberi izin | Tidak bisa menandai lunas, mengekspor kontak massal atau menyetujui draf sendiri |
| Keuangan | Transaksi, refund, HPP, potongan, pencairan, biaya dan ekspor keuangan | Tidak mengatur pengiriman atau melihat token integrasi |
| Pengamat | Ringkasan agregat yang diberikan pemilik | Tanpa data pribadi, perubahan atau ekspor mentah |

### Contoh penggunaan

- **Pagi, pemilik.** Buka bulan berjalan sampai kemarin. Periksa kesegaran data, selisih target dan tiga pekerjaan teratas. Tetapkan PIC serta tenggat. Hari ini yang masih berjalan diberi label sementara.
- **Sepanjang hari, CS.** Buka tugas saya, urutkan menurut jatuh tempo, cek riwayat kontak dan status pembayaran terbaru. Jika balasan perlu ditangani manusia, sistem menugaskan CS dan menjeda otomatisasi terkait.
- **Sore, marketing.** Bandingkan dua periode yang setara, buka alasan peringatan, catat keputusan, siapa pelaksana dan waktu evaluasi berikutnya.
- **Akhir minggu, keuangan.** Cocokkan pesanan, pembayaran, biaya dan pencairan dengan sumber. Tandai selisih yang belum selesai. Pemilik meninjau keputusan minggu lalu dan menetapkan prioritas berikutnya.

> Ukuran keberhasilan awal • Dalam uji pengguna, pemilik dapat menemukan gap target dan sumber utamanya dalam dua menit. CS dapat menemukan seluruh tugas tertunda miliknya tanpa membuka aplikasi lain untuk menyusun daftar.

## 03. Dashboard utama dan penelusuran data

Halaman pertama harus menjawab kondisi bisnis dan mengarahkan pengguna ke pekerjaan berikutnya. Perbarui hasil dari Scalev tanpa muat ulang. Pertahankan filter aktif dan tampilkan waktu pembaruan tiap sumber secara terpisah. Spesifikasi layar ada di PRD Frontend.

### Rancangan layar dari atas ke bawah

| Area | Tampilan awal | Saat dipilih |
|---|---|---|
| Target bulanan | Omzet paid bulan ini, persentase, gap, kebutuhan per hari, proyeksi | Grafik kumulatif aktual vs target dan rincian per hari |
| Kinerja | Order lunas, nilai rata-rata order, belanja aktual, laba operasional, rasio omzet terhadap iklan | Rumus, pembanding dan baris sumber. Sembunyikan laba untuk peran tanpa izin |
| Funnel | Prospek teridentifikasi, intent, order, paid, repeat. Cantumkan tahap dengan data kosong | Daftar yang masuk, lanjut atau berhenti pada tahap itu |
| Prioritas | Tagihan terbuka, tugas terlambat, biaya belum lengkap, indikasi fatigue, tes selesai | Antrean dengan PIC, alasan, nominal terdampak dan tenggat |
| Portofolio | Peringkat menurut unit, omzet bersih atau kontribusi. Jumlah produk siap, diuji, aktif | Detail produk, eksperimen, iklan dan pembeli sesuai hak akses |

### Menu dan perilaku bersama

Navigasi utama terdiri dari Ringkasan, Keuangan, Target, Produk & Tes, Iklan, Kontak, Pipeline (Editor / Pantau), Broadcast, Penjelajah Data dan Pengaturan. Di ponsel, kartu menjadi daftar dengan tindakan utama tetap terlihat.

- Pilih hari ini, kemarin, 7/30 hari terakhir, bulan ini atau tanggal khusus. Bandingkan durasi dan jam penutupan yang sama. Filter lanjutan mencakup toko, SKU, sumber, kampanye, status, PIC dan tahap.
- Penjelajah Data menyediakan tampilan order, pelanggan, pesan, biaya, iklan atau tugas. Pilih kolom, gabungkan syarat DAN/ATAU, simpan filter pribadi, cari ID, urutkan dan ekspor CSV sesuai izin. Filter mengikuti pengguna sampai halaman detail dan saat kembali.
- Tampilkan nol hanya untuk periode yang benar-benar terpantau. Bedakan kosong, belum tersambung, gagal sinkron dan akses terbatas. Filter yang tak berlaku dinonaktifkan disertai alasan.

> Uji layar • Klik angka 24 order lunas. Tabel harus berisi 24 ID berbeda meskipun ada order dengan beberapa produk. Jumlah pada ekspor harus cocok dengan tampilan untuk pengguna yang sama.

## 04. Integrasi dan tanggung jawab

Pemilik mengonfirmasi webhook dan API key tersedia pada Scalev dan WooWa. Koneksi, cakupan akses dan jenis peristiwa yang benar-benar diterima akan diuji di lingkungan terpisah sebelum aktivasi.

| Sumber | Jalur utama | Bila terganggu |
|---|---|---|
| Scalev | Webhook memperbarui transaksi. API key baca untuk histori, detail, pemeriksaan ulang dan rekonsiliasi [1–4, 10] | Tandai data tertunda. Ambil perubahan yang tertinggal melalui API dan tahan pengingat berisiko |
| Checkout intent | Pantau formulir yang merekam aktivitas dan ID percobaan. Hubungkan event terhenti atau selesai ke order [2–3] | Jika tidak terekam, tampilkan cakupan terbatas. Tetap tangani order belum lunas |
| WooWa Eco Bulanan | API key untuk permintaan pengiriman. Webhook untuk peristiwa masuk yang teruji. Petakan sesi, nomor dan ID pesan [5–7] | Tahan kirim bila sesi tidak sehat. Status tanpa bukti tetap tidak diketahui |
| Meta Ads | Ads Insights API wajib untuk belanja, impresi, klik tautan, jangkauan dan frekuensi. Hermes menyiapkan akses baca ads_read [8, 13–15] | Tampilkan waktu data terakhir. Tahan saran budget dan tandai laba sementara. CSV hanya untuk pemulihan tercatat |
| Keuangan / CS | HPP, komisi, biaya, pencairan, izin dan catatan yang belum tersedia dari penyedia | Input atau impor terotorisasi. Tampilkan kelengkapan tiap komponen |

### Pembagian peran ketiga sumber

1. **Scalev menentukan penjualan.** Ambil order dan pembayaran terverifikasi. Ad Funnel serta Web Analytics membantu memeriksa trafik dan asal kunjungan [11–12]. Jangan menghitung ulang pengeluaran dari kunjungan halaman.
2. **Meta menentukan belanja.** Sertakan setiap iklan dengan pengeluaran, termasuk yang tidak menghasilkan order. Tampilkan perubahan kinerja per akun, kampanye, ad set dan iklan. Tampilkan data materi hanya jika identitasnya terverifikasi.
3. **WooWa menangani pesan.** Hubungkan pengingat dan penawaran ke peluang CRM. Simpan bantuan WA sebagai informasi tambahan pada penjualan yang sama.

> Contoh • Jika dua iklan membelanjakan Rp300 ribu dan Rp200 ribu, tetapi hanya iklan pertama menghasilkan 6 order lunas, belanja bisnis tetap Rp500 ribu. CPA iklan pertama Rp50 ribu. Iklan kedua berstatus “Belum ada paid”.

## 05. Bagaimana transaksi masuk dan diperiksa

Scalev menjadi rujukan status pesanan dan pembayaran. Dashboard menyimpan riwayat peristiwa, menyatukan data yang datang terpisah dan mencatat selisih yang perlu diperiksa tim.

| Sinyal Scalev [2–3] | Perubahan dalam aplikasi |
|---|---|
| checkout_intent.abandoned | Catat percobaan terhenti setelah minimal 15 menit tanpa aktivitas. Buka kandidat pemulihan hanya jika identitas dan izin sesuai |
| checkout_intent.completed | Kaitkan ke order dan hentikan pengingat formulir. Tunggu bukti bayar |
| order.created / order.updated | Simpan order dan baris SKU. Lengkapi detail dari API bila data kurang. Pisahkan spam, draft dan pengujian |
| order.epayment_created | Periksa kesiapan metode dan tautan bayar. Tidak menambah omzet |
| payment.received | Konfirmasi paid atau settled. Tetapkan pembelian pertama kali saja. Perbarui status dana secara terpisah |
| payment.failed / order.payment_status_changed | Cek status terbaru. Konflik masuk antrean pemeriksaan dan menahan pesan |
| order.status_changed / order.deleted | Tinjau pembatalan atau penghapusan. Jaga bukti transaksi historis dan minta bukti refund sebelum mengurangi nilai |

### Kontrak pemrosesan

1. Verifikasi tanda tangan pada isi asli sesuai dokumentasi Scalev [9]. Simpan event valid dengan kunci unik koneksi dan unique_id sebelum memberi respons berhasil. Event ganda mengembalikan sukses tanpa memicu pekerjaan baru.
2. Pekerja latar membaca data terbaru saat event terlambat, tidak berurutan atau belum lengkap. Payload pembayaran dapat datang tanpa item [3]. Ambil detail order sebelum menghitung kontribusi atau menyusun penawaran.
3. Gunakan satu catatan penjualan per toko dan ID order. Event paid dan settled yang berbeda dapat mewakili pembelian sama. Simpan dua riwayat status, satu omzet dan satu pemicu pascapembelian.
4. Setiap malam cocokkan jumlah, nilai dan ID dengan sumber, tarik ulang rentang yang berubah memakai paginasi. Tandai perbedaan dan sediakan proses ulang aman. Impor historis dan pemutaran ulang tidak pernah mengirim pesan lama.

> Kasus penting • Pelanggan dapat kembali mengisi formulir setelah sempat pergi. Scalev hanya memicu abandoned sekali per intent [3]. Cek status terbaru sebelum mengirim, termasuk saat penjadwal menemukan intent itu lagi.

## 06. Pembaruan langsung dari Scalev

Saat ada pembayaran baru, pemilik yang sedang membuka dashboard melihat jumlah order, omzet, kemajuan target dan posisi pelanggan berubah tanpa menyegarkan halaman. Scalev menjadi rujukan transaksi.

### Jalur perubahan data

| Langkah | Perilaku yang harus terlihat atau dapat diaudit |
|---|---|
| 1. Inisialisasi | Aktifkan penerimaan webhook lebih dulu. Tarik histori dengan API key server, per halaman. Gabungkan menurut toko dan ID sumber. Jangan memicu pesan historis |
| 2. Terima | Catat waktu kejadian di Scalev dan waktu diterima server. Simpan event yang sah sebelum menjawab sukses. Gunakan rahasia tanda tangan terpisah dari API key [9–10] |
| 3. Proses | Periksa data yang kurang lewat API. Simpan order, riwayat, perubahan peluang, pembatalan pesan dan pemberitahuan keluar dalam satu transaksi |
| 4. Perbarui layar | Setelah transaksi berhasil, kirim sinyal perubahan melalui Server-Sent Events (SSE) sesuai hak toko. Layar mengambil ulang angka dan rincian terpengaruh dengan filter saat ini |
| 5. Pulihkan | Jika koneksi layar putus, tampilkan peringatan dan periksa server tiap 30 detik. Saat tersambung kembali, lanjutkan dari revisi terakhir atau tarik ulang tampilan jika ada celah |

### Target layanan yang diusulkan

- **Kecepatan.** Dalam uji 100 event valid dengan layar aktif dan sumber sehat, minimal 95 terlihat paling lambat 10 detik sejak diterima server. Catat juga selisih waktu dari Scalev sampai server. Keterlambatan penyedia dilaporkan terpisah.
- **Kesegaran.** Tampilkan status Langsung, Tertunda atau Terputus. Periksa koneksi layar lewat sinyal berkala. Jika dua sinyal 15 detik terlewat, aktifkan pemeriksaan cadangan. Toko sepi tetap bisa sehat.
- **Kecocokan.** Periksa perubahan order via API tiap 5 menit bila kuota memungkinkan. Gunakan rentang bertumpang tindih, simpan posisi setelah sukses dan cocokkan total per toko setiap malam. Jika ada celah, tahan pesan terkait sampai status terkini terbukti.

> Samakan periode, toko, zona waktu, status dan dasar rupiah sebelum membandingkan angka dengan dashboard Scalev. Pisahkan nilai order dibuat dari omzet lunas. Buka daftar ID yang menjelaskan selisih.

## 07. Editor pipeline berbentuk flowchart

Pemilik dapat mengubah perjalanan pelanggan dari kanvas tanpa menulis kode. Pilih alur kosong atau salin contoh akuisisi, pemulihan checkout, pengingat bayar, upsell maupun cross-sell. Setiap produk boleh memiliki aturan berbeda.

### Cara mengatur alur

1. Pilih toko, produk, nama dan pemicu. Seret blok dari panel kiri ke kanvas, hubungkan titik keluaran ke blok tujuan, lalu beri label pada cabang. Sediakan zoom, geser, duplikat, hapus, urungkan dan ulangi.
2. Klik blok untuk mengatur syarat di panel kanan. Simpan otomatis sebagai draf beserta posisi blok dan garis. Pengguna bisa menambahkan tahap bisnis, mengganti nama atau menyisipkan langkah di tengah alur.
3. Pilih Simulasikan, masukkan data contoh dan percepat waktu tunggu. Sorot jalur yang dilalui, alasan cabang, pratinjau pesan, tugas dan waktu tindakan berikutnya tanpa menghubungi pelanggan.

| Jenis blok | Pengaturan yang tersedia |
|---|---|
| Pemicu | Kontak masuk, intent terhenti, order tercipta, pembayaran sah, balasan terverifikasi atau jadwal |
| Kondisi | Produk, status bayar, nilai order, kepemilikan, izin, tag dan waktu. Gabungkan DAN/ATAU, pilih cabang Ya, Tidak atau data belum pasti |
| Tunggu | Durasi, waktu WIB atau tunggu event dengan tenggat dan jalur jika tidak terjadi |
| Tindakan | Kirim WooWa melalui template, buat tugas CS, ubah tahap manual, beri tag, buat peluang penawaran |
| Akhir | Selesai, dibatalkan atau perlu penanganan CS. Tahap lunas selalu membutuhkan bukti transaksi |

### Mode Pantau

Diagram yang sama menampilkan jumlah pelanggan per langkah, waktu tunggu, rasio pindah cabang, kegagalan dan omzet terkait. Klik blok untuk membuka daftar peluang serta riwayat satu pelanggan. Gunakan filter versi dan periode. Daftar tugas CS mengikuti alur aktif.

> Contoh perubahan mandiri • Ubah jeda 60 menjadi 90 menit khusus produk A, tambahkan kondisi nilai transaksi dan tugaskan CS pada order bernilai tinggi. Produk B tetap memakai alur sebelumnya.

## 08. Contoh alur yang bisa diubah

Contoh ini memakai order yang sudah terbentuk. Jeda, percabangan dan pilihan tindakan dapat diubah per produk. Status bayar dan izin selalu diperiksa kembali sebelum pesan keluar.

```mermaid
flowchart TD
    A[Order dibuat di Scalev] --> B[Tunggu 60 menit]
    B --> C{Sudah lunas?}
    C -->|Ya| D[Batalkan pengingat]
    D --> E[Evaluasi penawaran lanjutan]
    C -->|Belum| F{Tagihan dan izin valid?}
    F -->|Ya| G[Antrekan pengingat WooWa]
    F -->|Tidak| H[Selesai tanpa pesan]
    C -->|Tidak pasti| I[Tahan dan cek ulang]
    F -->|Tidak pasti| I
```

### Aturan saat mengubah versi

- **Validasi.** Tolak aktivasi bila pemicu ganda dalam satu alur, blok terputus, jalur buntu, siklus, syarat tanpa keluaran, atau pesan tanpa template. Tunjukkan blok yang harus diperbaiki. Setiap cabang berakhir atau menunggu dengan tenggat.
- **Aktivasi.** Pemilik meninjau perubahan dan simulasi, lalu mengaktifkan versi terkunci. Versi baru menerima kejadian baru. Pelanggan yang sedang menunggu tetap memakai versi asal. Cegah dua alur mengirim pesan untuk tujuan dan pemicu yang sama.
- **Kendali.** Jeda menghentikan pekerjaan baru dan menahan antrean terkait. Lanjutkan setelah pemeriksaan ulang. Pemilik dapat membatalkan sisa pekerjaan atau mengembalikan versi untuk pemicu berikutnya. Catat siapa, waktu dan alasan.

> Pembayaran, pencabutan izin dan konflik diproses walaupun timer belum selesai atau alur dijeda. Pengingat yang tidak relevan dibatalkan segera. Pengguna tidak dapat mematikan pemeriksaan wajib melalui kanvas.

## 09. Template alur akuisisi

Satu kartu mewakili satu peluang. Daftar ini adalah contoh tahap yang dapat diubah lewat editor. Order langsung masuk pada tahap yang terbukti. Jangan membuat riwayat prospek fiktif.

### Alur A • Akuisisi

| Tahap | Aturan masuk dan tindakan | Keluar ketika |
|---|---|---|
| Prospek masuk | Form atau CS mencatat kontak, sumber, minat dan izin. Tetapkan PIC | Mulai checkout, order langsung atau ditutup |
| Checkout aktif | Intent teridentifikasi masih diisi. Jangan ganggu | Terhenti atau order dibuat |
| Checkout terhenti | Intent abandoned tanpa order. Tinjau kelayakan pemulihan dan tautan | Aktif lagi, order terbentuk atau masa tindak lanjut habis |
| Menunggu bayar | Order valid terbentuk dan belum lunas. Tampilkan nominal dan batas bayar | Lunas, batal, kedaluwarsa atau konflik |
| Lunas / menang | Pembayaran terverifikasi. Tutup tugas penagihan, catat produk yang dimiliki | Kartu asal tetap menang. Buat peluang lanjutan bila memenuhi syarat |
| Ditutup / hilang | Catat alasan seperti batal, tidak tertarik, kedaluwarsa atau duplikat | Bukti bayar terlambat dapat mengoreksi status dengan jejak audit |

### Aturan kerja CS

Kartu berisi nama tersamarkan sesuai izin, produk, nilai potensi, umur tahap, waktu respons terakhir, tugas berikut, PIC dan indikator izin. Filter menurut umur, kampanye, produk atau PIC. Tampilan daftar mendukung pembagian tugas massal dan penggantian PIC.

CS dapat memindahkan peluang di tahap manual yang diizinkan alur. Perpindahan mencatat tahap lama dan baru, alasan, sumber, waktu serta pelaku. Status bayar dilindungi. Balasan dan konflik menahan otomatisasi terkait.

> Contoh • Pukul 09.00 pembeli mulai checkout. Setelah 09.15 ada sinyal terhenti. Pukul 09.22 order dibuat. Pengingat formulir dibatalkan. Pukul 09.31 order lunas. Pengingat bayar ikut dibatalkan. Hasilnya satu kartu menang, satu pembelian dan nol pesan pengingat.

## 10. Template alur pembelian lanjutan

Salin alur ini untuk membuat cabang upsell atau cross-sell per SKU. Setiap kartu menghubungkan pembelian asal, penawaran yang spesifik dan transaksi baru jika berhasil.

### Alur B • Upsell dan cross-sell

| Tahap | Syarat dan perubahan |
|---|---|
| Kandidat | Order asal lunas, akses produk berhasil atau dikonfirmasi CS, jeda terpenuhi, produk tujuan masih aktif dan belum dimiliki |
| Siap ditawari | Izin pemasaran sah, tidak ada komplain terbuka, refund terkait, penawaran serupa atau penolakan aktif. Pilih satu prioritas |
| Ditawari | Ada bukti pengiriman yang disepakati. Simpan penawaran, versi pesan, waktu dan tautan bertanda. Jika bukti belum jelas, tahan untuk dicek |
| Berminat | Pelanggan merespons positif atau CS mencatat minat. Klik dilaporkan sendiri, tanpa otomatis menyimpulkan minat |
| Menunggu bayar | Ada order tujuan yang cocok. Hentikan promosi tujuan itu dan hubungkan alur pembayaran ke kartu yang sama |
| Menang / hilang | Order tujuan lunas atau penawaran ditolak/kedaluwarsa. Simpan hasil, alasan dan nilai aktual. Pembelian langsung boleh melewati tahap antara |

### Pemetaan penawaran

- **Upsell.** Pembeli e-book satuan ditawari paket yang lebih lengkap. Jika upgrade hanya membayar selisih, catat hanya uang tambahan yang benar-benar dibayar.
- **Cross-sell.** Pembeli satu e-book ditawari judul pelengkap. Contoh ilustratif dari arsip NgajiGaes adalah Fiqih Thaharah dan Fiqih Umroh. Pemilik tetap perlu menetapkan kecocokan, stok akses dan harga aktual.
- **Prioritas.** Atur produk pemicu, tujuan, isi bundel, jenis, jeda, masa berlaku, skor prioritas dan pengecualian. Cek kepemilikan sampai komponen bundel. Pembelian di kanal lain membatalkan tawaran yang sudah tidak relevan.

> Satu transaksi, satu hasil utama • Hubungkan order baru dengan ID penawaran atau tautan yang terverifikasi. Jika ada dua kandidat yang sama kuat, catat repeat tanpa atribusi sampai ditinjau. Jangan membuat kartu akuisisi kedua untuk order yang sudah terhubung ke alur B.

## 11. Pengaturan WooWa dan broadcast

Akun NgajiGaes memakai WooWa Eco Bulanan. Get Key dan Set Webhook terlihat di menu My WhatsApp. Pisahkan koneksi uji dan produksi. Mulai dari simulasi, lalu gunakan Test Send Message hanya untuk nomor internal yang disetujui.

### Dari segmen ke pengiriman

1. **Tentukan tujuan.** Pilih sekali kirim atau blok pesan di editor alur. Buat segmen dinamis dari produk dibeli/belum dimiliki, tanggal, tahap, nilai pembelian, sumber, izin dan waktu kontak terakhir.
2. **Tinjau audiens.** Tampilkan jumlah sebelum dan sesudah penyaringan, rincian alasan pengecualian dan sampel tersamarkan. Bekukan daftar calon saat persetujuan. Penerima baru menunggu persetujuan berikutnya untuk kampanye sekali kirim.
3. **Susun pesan.** Pilih pengirim, bahasa, template dan variabel yang diizinkan. Pratinjau dengan data uji. Jika nama kosong gunakan sapaan umum. Tautan wajib yang tidak valid memblokir pesan.
4. **Setujui.** Pemilik menyetujui versi alur, pengirim, daftar calon, jadwal dan estimasi biaya. Setiap perubahan menghasilkan draf yang perlu disetujui sebelum aktivasi.
5. **Kirim bertahap.** Antrean per penerima mengecek ulang status, izin dan batas frekuensi tepat sebelum mengirim. Sediakan jeda, lanjut, batalkan sisa, tombol henti seluruh pengirim dan daftar kegagalan.

### Usulan jadwal uji, seluruhnya bisa diubah

| Alur | Waktu paling awal | Tunda atau batalkan jika |
|---|---|---|
| Kembali ke checkout | 30 menit sejak aktivitas terakhir dan sudah berstatus abandoned | Aktif kembali, ada order, tautan pemulihan kosong atau lewat masa berlaku |
| Pengingat bayar | 60 menit setelah order valid, sebelum jatuh tempo | Sudah bayar, batal, sengketa, lewat batas atau tautan tidak tersedia |
| Upsell | 2 hari setelah akses produk asal terkonfirmasi | Paket sudah dimiliki, refund atau akses bermasalah |
| Cross-sell | 7 hari setelah akses terkonfirmasi | Ada tawaran prioritas lebih tinggi, produk sudah dimiliki atau izin dicabut |

> Usulan awal • Kirim pukul 09.00–18.00 WIB. Maksimal satu pesan otomatis dari empat alur ini per nomor per 24 jam dan dua promosi per tujuh hari. Bila jadwal bergeser, ulangi semua pemeriksaan. Masa berlaku tidak ikut bergeser.

## 12. Izin, penghentian dan hasil pesan

Nomor pada formulir belum membuktikan izin menerima promosi. Simpan bukti per tujuan, sumber formulir, versi persetujuan, waktu, kanal dan riwayat pencabutan. Nomor historis tanpa bukti tidak masuk antrean otomatis.

### Pemeriksaan terakhir sebelum kirim

- **Kelayakan kanal.** Cocokkan tujuan pesan dengan izin dan kebijakan WhatsApp [7]. Untuk WhatsApp Business Platform, gunakan template disetujui saat bisnis memulai percakapan atau di luar jendela layanan 24 jam. Jangan menganggap pengingat checkout otomatis termasuk kategori layanan.
- **Permintaan berhenti.** Tangani STOP, BERHENTI, permintaan bebas melalui CS dan opt-out dari kanal lain. Blokir nomor segera, hentikan antrean, simpan bukti. Pendaftaran ulang perlu izin baru. Jika jalur berhenti tidak dapat diproses andal, tahan produksi.
- **Prioritas.** Blokir dan konflik mengalahkan semua aturan. Penanganan CS menunda otomatisasi. Pengingat bayar mengalahkan pemulihan checkout. Satu penawaran relevan mengalahkan promosi massal. Terapkan batas lintas pengirim.
- **Kegagalan.** Jika status transaksi tidak bisa diperiksa, tunda. Pada kegagalan sementara yang pasti belum terkirim, coba ulang terbatas dengan jeda bertambah. Jika hasil permintaan tidak diketahui, tahan hingga direkonsiliasi. Jangan kirim ulang secara buta.

### Apa yang dilaporkan

| Ukuran | Definisi operasional |
|---|---|
| Jangkauan | Penerima unik yang lolos, masuk antrean, diblokir per alasan, diterima penyedia, gagal dan tidak diketahui |
| Respons | Sampai, dibaca dan dibalas hanya bila ada bukti yang dapat dipetakan. Tampilkan “tidak tersedia” jika tak didukung |
| Pemulihan | Intent terhubung yang menjadi order lunas dalam 72 jam setelah pesan diterima penyedia / intent unik yang menerima status itu. Pisahkan pengingat order belum lunas |
| Penawaran | Order tujuan lunas terkait dalam 7 hari / peluang unik yang ditawari. Tampilkan jumlah, nilai bersih, biaya kirim dan opt-out |

> Interpretasi • Jendela 72 jam dan 7 hari adalah usulan. Pisahkan kelompok yang belum melewati jendela penuh. Penjualan setelah pesan menunjukkan hubungan waktu. Untuk mengukur tambahan penjualan, bandingkan dengan kelompok acak yang tidak mendapat pesan.

## 13. Dashboard keuangan

Tampilkan tiga tampilan terhubung. Laba rugi menjelaskan hasil usaha, pencairan menjelaskan posisi dana, dan rekonsiliasi menunjukkan perbedaan dengan sumber. Definisi di bawah adalah usulan laporan manajemen untuk produk digital sekali bayar.

| Baris laporan | Aturan pencatatan | Contoh simulasi |
|---|---|---|
| Nilai order masuk | Nilai barang setelah diskon saat order dibuat, termasuk yang belum lunas | Rp12.000.000 |
| Omzet paid | Nilai barang setelah diskon pada pembayaran penuh pertama, tanpa ongkir dan pajak titipan | Rp10.000.000 |
| Penjualan bersih | Omzet paid dikurangi refund terkonfirmasi Rp400.000 pada tanggal refund | Rp9.600.000 |
| Laba kotor | Penjualan bersih dikurangi HPP aktual Rp1.600.000 | Rp8.000.000 |
| Kontribusi sebelum iklan | Laba kotor dikurangi fee transaksi, komisi dan biaya variabel lain Rp500.000 | Rp7.500.000 |
| Kontribusi setelah iklan | Dikurangi belanja iklan aktual Rp3.000.000 | Rp4.500.000 |
| Laba operasional | Dikurangi biaya operasional Rp1.200.000 termasuk alokasi langganan dan VPS | Rp3.300.000 |

### Posisi dana dan biaya

- Bedakan paid, settled, saldo tersedia menurut penyedia, pencairan yang diajukan dan kas yang benar-benar masuk bank. Satu pencairan dapat mencakup banyak transaksi. Tampilkan bruto, potongan, neto, tanggal dan referensi. Jika saldo tidak tersedia, jangan menebak dari omzet.
- Bedakan pagu iklan bulanan, pengaturan harian, belanja aktual dan sisa pagu. Biaya aktual dicatat sekali. Top-up adalah perpindahan dana. Jangan kurangi fee yang sama lagi saat pencairan. Pisahkan biaya iklan dari biaya operasional.
- HPP dicatat per SKU berdasarkan tanggal berlaku, termasuk nilai nol yang dikonfirmasi. Jika ada refund, balik biaya hanya yang benar-benar pulih. Koreksi periode terkunci membutuhkan alasan dan persetujuan keuangan.

> Tampilkan “laba sementara” jika biaya belum lengkap, beserta daftar yang kurang. Laba bersih setelah pajak hanya ditampilkan setelah pos nonoperasional dan pajak dilengkapi serta disetujui keuangan. Contoh ini berhenti di laba operasional.

## 14. Target omzet dan kebutuhan harian

Pemilik memilih bulan, toko atau seluruh bisnis, dasar pengukuran, nilai target dan pagu iklan. Gunakan omzet paid sebagai bawaan. Alternatif penjualan bersih memakai refund pada tanggal terjadinya. Cantumkan dasar yang dipilih pada setiap layar.

### Contoh simulasi • Bulan dengan 30 hari

| Indikator | Perhitungan hingga akhir hari ke-15 | Hasil |
|---|---|---|
| Target dan realisasi | Target Rp90 juta, omzet paid Rp42 juta | 46,67% tercapai |
| Seharusnya terkumpul | Rp90 juta × 15 / 30 | Rp45 juta |
| Selisih terhadap laju | Rp42 juta dikurangi Rp45 juta | Tertinggal Rp3 juta |
| Sisa nominal | Maksimum antara nol dan target dikurangi aktual | Rp48 juta |
| Perlu per hari | Rp48 juta dibagi 15 hari tersisa | Rp3,2 juta |
| Proyeksi linear | Rp42 juta dibagi 15 hari × 30 hari | Rp84 juta |
| Kebutuhan order | Jika nilai rata-rata Rp80.000, bulatkan ke atas Rp3,2 juta / Rp80.000 | 40 order per hari |

### Interaksi dan kondisi khusus

- Grafik menampilkan garis kumulatif target, aktual hingga hari selesai dan proyeksi putus-putus. Hari berjalan tampil terpisah agar angka pukul 10.00 tidak dibandingkan dengan satu hari penuh.
- Tampilkan selisih rupiah dan status di depan, sesuai, atau tertinggal. Bawaan menggunakan target harian merata. Untuk rencana kampanye musiman, pemilik bisa memberi bobot harian dengan total 100%.
- Jika belum ada hari selesai, proyeksi belum tersedia. Jika bulan berakhir, tampilkan hasil akhir tanpa pembagian dengan nol. Saat target terlampaui, tampilkan persentase sebenarnya dan kebutuhan sisa nol. Target kosong memunculkan tindakan “Atur target”.
- Catat riwayat revisi, nilai awal, alasan dan pengubah. Pecahan target per produk harus cocok dengan induk atau menyisakan pos belum dialokasikan. Jangan menjumlahkan target induk dan anak.

> Pengambilan keputusan • Gap target memicu pemeriksaan sumber masalah. Periksa laju checkout, pembayaran, nilai per order, pembelian ulang dan margin sebelum mempertimbangkan tambahan anggaran.

## 15. Katalog, produk siap dan eksperimen

Pisahkan kesiapan produk dari hasil satu tes iklan. Produk yang sudah laku tetap dapat menguji materi baru tanpa kehilangan status penjualannya.

### Daftar produk

Kartu menampilkan SKU, varian, harga, HPP, status kesiapan, status penjualan, tanggal tes terakhir, jumlah order lunas, omzet bersih, kontribusi, PIC dan tindakan berikut. Sediakan tampilan Siap diuji, Sedang diuji, Aktif, Ditunda dan Arsip. Lencana “sedang diuji” berasal dari eksperimen yang benar-benar berjalan.

| Langkah | Syarat yang dicatat | Tindakan |
|---|---|---|
| Draf ke siap | Berkas dan akses produk teruji, harga, HPP, margin, LP, checkout, event paid, materi dan PIC lengkap | Tampilkan yang masih kurang. Simpan bukti pengecekan |
| Siap ke pengujian | Hipotesis, satu variabel utama, audiens, versi materi, kampanye, tanggal, batas rugi, pagu, target biaya dan minimum bukti | Cadangkan pagu tes. Mulai saat iklan benar-benar berjalan |
| Selama tes | Belanja vs pagu, klik, checkout, paid, refund, biaya per paid dan kontribusi | Lanjut, hentikan untuk evaluasi atau tandai masalah pelacakan |
| Evaluasi | Periode dan volume memenuhi syarat atau pagu habis. Bandingkan tujuan awal dengan hasil | Lolos, iterasi, berhenti atau belum cukup bukti. Catat alasan dan tes berikut |
| Setelah lolos | Hasil konsisten dan kapasitas layanan tersedia | Aktifkan produk. Ajukan kenaikan budget terpisah bila memenuhi aturan |

### Kapan menguji produk baru

Usulan awal adalah membuka satu slot saat jumlah tes berjalan di bawah kapasitas yang ditetapkan pemilik, ada produk siap dan sisa dana uji mencukupi. Hitung dana bebas dari pagu tes dikurangi belanja tes dan sisa komitmen tes aktif. Cek juga pagu bisnis keseluruhan.

Urutkan kandidat berdasarkan prioritas pemilik, bukti permintaan yang bisa dibuka, potensi kontribusi dan tanggal siap. Jika ada iklan lelah pada produk yang masih menguntungkan, uji materi baru untuk produk itu secara terpisah.

> Contoh • Pagu uji Rp2 juta, sudah terpakai Rp900 ribu, komitmen tersisa Rp600 ribu. Dana bebas Rp500 ribu. Tes baru Rp700 ribu ditahan meski ada slot kosong. Nominal ini hanya simulasi.

## 16. Atribusi dan definisi metrik

Iklan, transaksi dan pesan menjawab pertanyaan yang berbeda. Total bisnis berasal dari transaksi. Pengguna dapat membuka metode atribusi dan melihat bagian omzet yang belum bisa ditautkan ke iklan.

### Aturan penyambungan

Simpan ID akun, kampanye, ad set, iklan, materi bila tersedia, UTM, waktu, bukti klik dan sumber. Usulan atribusi akuisisi menggunakan klik berbayar terakhir yang dapat diverifikasi dalam 7 hari sebelum order. Satu order mendapat maksimal satu kredit utama. Pisahkan sumber organik yang diketahui dari sumber tak diketahui.

Tag pemulihan dan pembelian lanjutan adalah dimensi tambahan. Order Rp100.000 dari iklan yang dibantu WA tetap menyumbang Rp100.000 ke bisnis. Jika tersedia, beri label dan jendela pada konversi Meta. Jangan menjumlahkannya dengan penjualan Scalev.

| Metrik | Pembilang dan penyebut |
|---|---|
| Nilai rata-rata order | Omzet paid / jumlah order unik yang pertama kali lunas dalam periode |
| Konversi order | Order dari kelompok tanggal pembuatan yang lunas dalam 7 hari / semua order valid dalam kelompok itu |
| Pembeli ulang dan LTV | Pelanggan dengan minimal dua order lunas sampai tanggal evaluasi / seluruh pembeli sampai tanggal itu. LTV historis per kontak adalah akumulasi penjualan bersih sejak awal cakupan |
| CTR tautan dan CPC | Klik tautan / impresi dan belanja / klik tautan. Ambil frekuensi Meta pada periode dan level yang sama |
| CPA paid dan ROAS internal | Belanja / order lunas teratribusi dan penjualan bersih teratribusi / belanja dari kelompok klik yang sama |
| MER | Seluruh penjualan bersih periode / total belanja iklan periode, termasuk penjualan tanpa atribusi |

### Jaga perbandingan tetap adil

Untuk keputusan iklan, gunakan kelompok tanggal klik dan tunggu jendela konversi serta keterlambatan bayar yang disepakati. Tetapkan batas pembayaran, usulan 7 hari dari order. Sajikan sinyal awal harian untuk pemantauan, seperti lonjakan belanja atau penurunan CTR. Beri label sementara. Laporan keuangan mengikuti tanggal paid dan refund. Koreksi refund pada analisis iklan dikembalikan ke kelompok asal.

> Tanpa penyebut valid, tampilkan “belum terukur”. Jika ada belanja tanpa order, tampilkan “belum ada paid” beserta belanja dan batas rugi. Jangan menjumlahkan reach harian atau merata-ratakan rasio tanpa bobot.

## 17. Aturan keputusan iklan

Aplikasi membuat usulan dan tugas bagi tim. Pemilik atau marketer berwenang mencatat keputusan. Perubahan budget dilakukan manual di platform iklan. Setiap saran menampilkan angka pemicu, bukti pembanding, tingkat kelengkapan, batas biaya dan waktu tinjau.

### Hitung batas biaya berdasarkan produk

Simulasi per order menggunakan penjualan bersih Rp100.000, HPP Rp15.000 dan biaya variabel Rp10.000. Batas CPA sebelum biaya tetap adalah Rp75.000. Jika bisnis ingin menyisakan kontribusi Rp25.000 per order, target CPA maksimal Rp50.000. ROAS target 2,00× dan ROAS impas sebelum biaya tetap 1,33×. Jika margin tidak positif, tahan scale.

### Contoh parameter uji yang perlu dikalibrasi

| Prioritas | Bukti yang diperiksa | Usulan |
|---|---|---|
| 1. Kualitas data | Sinkron gagal, belanja tidak lengkap, atribusi tidak memadai, biaya kosong atau periode belum matang | Tahan keputusan performa. Buka tugas perbaikan |
| 2. Batas biaya | Pagu habis, atau belanja matang minimal 2× target CPA tanpa paid | Peringatkan segera saat pagu habis meski data belum matang. Periksa alur dan tinjau penghentian |
| 3. Turunkan | CPA lebih dari 120% target pada dua periode matang dengan sampel cukup atau kontribusi negatif | Periksa perubahan harga, LP, pembayaran dan audiens. Usulkan pengurangan 10% bila penyebab iklan terkonfirmasi |
| 4. Indikasi fatigue | Pada materi dan audiens setara, frekuensi naik minimal 20%, CTR turun minimal 20% dan CPA naik minimal 20% | Tahan kenaikan. Tinjau perubahan penempatan dan uji materi pengganti |
| 5. Naikkan | CPA maksimal 90% target dan kontribusi positif pada dua periode. Ada sisa pagu, tanpa sinyal masalah | Usulkan kenaikan 10% pada level pengatur budget. Catat realisasi dan tunggu evaluasi |
| 6. Pertahankan | Hasil campuran, sampel tipis atau baru ada perubahan | Tampilkan bukti yang masih diperlukan dan tanggal evaluasi |

Bandingkan dua rentang matang 7 hari yang berurutan. Usulan minimum per periode untuk saran performa adalah 10 paid dan 2.000 impresi, kecuali pemeriksaan batas biaya. Perubahan relatif memerlukan pembanding positif. Periksa batas biaya terpisah setiap saat. Setelah perubahan, tunggu minimal 72 jam dan bukti matang baru sebelum usulan kenaikan berikutnya.

## 18. Arsitektur untuk domain dan VPS

Usulan awal memakai satu aplikasi modular, PostgreSQL, pekerja antrean dan penjadwal. Mulai dengan antrean berbasis basis data bila beban memadai. Tambahkan layanan antrean tersendiri setelah ada bukti kebutuhan. Pisahkan lingkungan uji dari produksi.

### Alur teknis

| Lapisan | Tanggung jawab | Kontrol operasional |
|---|---|---|
| Web dan API internal | Halaman responsif, login, validasi peran, filter dan ekspor | HTTPS, MFA untuk akses sensitif, pembatasan permintaan dan sesi |
| Konektor masuk | Webhook Scalev dan WooWa, API baca Scalev, Meta Ads Insights baca saja | Validasi sumber, karantina data cacat, riwayat sinkron dan proses ulang |
| Basis data | Transaksi, riwayat status, bukti izin, aturan dan ringkasan harian | Kunci unik, transaksi atomik, indeks toko, tanggal, status dan PIC |
| Antrean keluar | Buat tugas, evaluasi kelayakan dan kirim pesan | Kunci per penerima, batas kecepatan sesuai kanal, cek sebelum kirim dan henti darurat |
| Observasi | Pantau kegagalan, umur antrean, selisih transaksi, kapasitas disk dan cadangan | Alarm ke pemilik di aplikasi. Sediakan panduan pemulihan untuk petugas |

### Konektor Meta wajib di server

Hermes menyiapkan aplikasi, akun iklan dan akses ads_read [8, 13–15]. Usulan sinkron setiap 30 menit untuk hari berjalan, lalu periksa ulang tujuh hari terakhir tiap malam. Pisahkan laporan harian dari jangkauan dan frekuensi rentang penuh. Lihat Brief Hermes untuk kontrak, pengujian dan pemulihan.

Layar mengambil hasil dari server internal. Pertahankan data lengkap terakhir saat gagal. Setelah 60 menit tanpa sinkron lengkap, tandai Meta tertunda. Kegagalan akses atau data parsial langsung menahan rekomendasi iklan. Jika biaya belum lengkap, tandai laba sementara. Transaksi Scalev dan tugas CS tetap berjalan.

### Data pribadi dan ketahanan

- Simpan waktu dalam UTC dan tampilkan WIB. Nilai rupiah menggunakan bilangan bulat. Rahasia integrasi disimpan terenkripsi di server dengan akses terbatas. Sensor nomor, token dan tautan pemulihan di log, ekspor dan pesan kesalahan.
- Catat akses sensitif, ekspor, persetujuan dan perubahan biaya. Tentukan masa simpan per jenis data bersama pemilik. Dukung permintaan koreksi, penghapusan atau anonimisasi sesuai kebutuhan retensi. Batasi impor CSV, periksa format dan amankan sel yang menyerupai formula saat ekspor.
- Usulan awal cadangan terenkripsi harian di luar VPS dan latihan pemulihan setiap bulan. Target pemulihan 4 jam dan kehilangan data maksimal 24 jam. Setelah pemulihan, cocokkan ulang pembayaran, opt-out dan pesan yang sudah keluar sebelum menyalakan pengiriman.

> Target uji awal • Pada simulasi 100.000 order dan 10 pengguna bersamaan, 95% permintaan ringkasan selesai dalam 3 detik. Target tampilan Scalev dijelaskan di bagian 06. Uji kapasitas VPS sebelum menjanjikan angka ini.

## 19. Urutan pengembangan

Bangun satu alur transaksi secara menyeluruh lebih dulu. Tahap berikutnya dibuka setelah bukti di kolom kanan tersedia. Tim tetap bisa memakai laporan saat kanal pesan belum siap.

| Tahap | Hasil yang bisa dipakai | Syarat selesai |
|---|---|---|
| 0 • Validasi | Uji Scalev, WooWa Eco dan akses Meta baca saja bersama Hermes | Konfirmasi toko, sesi, akun Meta, mata uang, zona waktu, izin baca dan sampel dari setiap sumber |
| 1 • MVP laporan | Login, hak akses, Scalev real-time, Meta terjadwal, katalog, target, keuangan dan penjelajah | Lolos uji latensi dan rekonsiliasi tujuh hari. Rilis laporan lengkap memerlukan konektor Meta tervalidasi |
| 2 • CRM | Editor flowchart, versi, simulasi, tampilan pantau, kontak, izin dan tugas CS | Pemilik mengubah cabang sendiri dan menguji jalur lunas, belum bayar dan opt-out tanpa kirim nyata |
| 3 • Aktivasi WA | Koneksi tervalidasi, uji internal, satu alur terbatas, lalu pemulihan dan penawaran bertahap | Persetujuan pemilik, izin penerima, penghentian, kegagalan dan pembatalan karena paid sudah teruji |
| 4 • Keputusan iklan | Atribusi order, evaluasi tes dan riwayat rekomendasi | Uji pada histori. Tahan saran bila data tertunda, belum matang, tidak lengkap atau tidak sebanding |

### Ukuran keberhasilan setelah rilis

Dalam dua minggu pertama ukur waktu menyusun laporan, persentase order yang cocok, selisih pencairan, umur tugas CS dan proporsi belanja yang terpetakan. Gunakan hasil periode awal untuk menetapkan sasaran peningkatan bersama tim.

Untuk CRM, pantau pemulihan, kontribusi penawaran setelah biaya, opt-out dan keluhan. Setiap pesan ganda, pengiriman setelah opt-out atau tagihan setelah status lunas diketahui memicu penghentian alur terkait dan investigasi.

### Batas versi awal

Belum mencakup pembuatan checkout pengganti, pembukuan lengkap, prediksi otomatis berbasis AI, perubahan budget langsung di platform, atau pengelolaan aktivitas konten seluruh divisi. Laporan mingguan pemilik dapat memakai ringkasan dan ekspor yang sama.

## 20. Uji penerimaan lintas modul

Uji dengan data sintetis atau data tersamarkan. Setiap kasus menyimpan masukan, hasil yang diharapkan, hasil aktual dan bukti. Daftar ini menjadi kriteria pengujian aplikasi saat dibangun.

| ID | Skenario | Hasil wajib |
|---|---|---|
| U01 | Event ganda, urutan terbalik, paid lalu settled | Satu penjualan dan satu kartu menang. Status dana terbaru bertahan |
| U02 | Form terhenti, lalu aktif kembali atau menjadi order | Pemulihan dibatalkan. Order baru tetap belum menyumbang omzet |
| U03 | Sudah bayar tepat sebelum antrean mengirim | Pemeriksaan terakhir membatalkan pesan. Jika API gagal, pengiriman ditahan |
| U04 | Nomor sama dalam dua format, STOP saat broadcast | Satu penerima. Hentikan sisa antrean lintas kampanye dan simpan bukti |
| U05 | Timeout setelah permintaan dikirim ke WooWa | Status belum diketahui. Tidak ada percobaan ganda sebelum verifikasi |
| U06 | Dua item, diskon order, refund sebagian bulan depan | Total item cocok. Refund mengurangi bulan berikutnya. Pencairan tidak menambah omzet |
| U07 | Pelanggan punya produk tujuan lewat bundel | Tidak ada promosi produk yang sama. Order upgrade hanya menambah nilai aktual |
| U08 | Order Rp100 ribu dibantu iklan dan WA | Total bisnis Rp100 ribu, sumber utama satu, bantuan WA terlihat terpisah |
| U09 | Target 90 juta, aktual 42 juta pada hari 15/30 | Pencapaian 46,67%, perlu Rp3,2 juta per hari. Akhir bulan tidak membagi nol |
| U10 | Belanja kosong, data tertunda atau HPP belum diisi | Laba ditandai sementara dan saran kenaikan ditahan. Nol sah dibedakan dari kosong |
| U11 | CPA memenuhi syarat naik tetapi pagu habis | Peringatan pagu menang. Tidak ada perubahan platform |
| U12 | CS membuka URL keuangan atau ekspor toko lain | Akses ditolak server. Kejadian tercatat tanpa membocorkan data |
| U13 | Impor ulang file yang sama dan pulihkan cadangan | Nilai tetap sama, histori tidak memicu pengiriman dan opt-out diverifikasi ulang |
| U14 | Satu produk aktif dan tes materi masih berjalan | Produk tetap aktif dan muncul di filter tes. Belanja tidak terhitung dua kali |

## 21. Uji integrasi dan editor alur

Kriteria ini menguji apakah pemilik dapat menjalankan aktivitas harian tanpa mengubah kode. Gunakan toko uji atau data sintetis dan catat revisi alur, waktu serta hasil setiap percobaan.

| ID | Skenario | Hasil wajib |
|---|---|---|
| U15 | Buka dua layar dengan filter toko berbeda. Masukkan 100 event Scalev | Minimal 95 perubahan terlihat dalam 10 detik sejak diterima server pada layar yang sesuai. Filter tetap aktif dan tidak ada kebocoran antartoko |
| U16 | Putuskan koneksi layar lalu bayar satu order | Indikator tertunda muncul. Saat terhubung ulang, layar mengejar perubahan sekali tanpa muat ulang manual |
| U17 | Lewatkan satu webhook dan kirim ulang setelah sinkron API | Rekonsiliasi memulihkan order. Event susulan tidak menggandakan omzet atau pesan |
| U18 | Pemilik menyalin alur, mengubah timer, menyambung cabang dan membuka ulang draf | Posisi, syarat dan koneksi tersimpan. Simulasi menyorot jalur yang benar tanpa mengirim pesan |
| U19 | Buat siklus, cabang tanpa tujuan atau blok pesan tanpa template | Aktivasi ditolak dengan penanda blok. Versi aktif sebelumnya tetap berjalan |
| U20 | Ubah jeda 60 menjadi 90 menit ketika pelanggan lama sedang menunggu | Pelanggan lama mengikuti 60 menit, yang baru 90 menit. Keduanya berhenti jika lunas sebelum pengingat |
| U21 | Jeda alur, cabut izin, lalu lanjutkan | Pesan dibatalkan, alasan dapat ditelusuri. Mengembalikan versi sebelumnya tidak menghidupkan pesan |
| U22 | Webhook WooWa masuk dua kali atau tidak memiliki bukti status sampai | Balasan yang sama hanya tercatat sekali. Status tanpa bukti tetap tidak diketahui |
| U23 | Akses Meta gagal saat Scalev masih menerima order | Omzet dan CRM tetap aktif. Tampilkan waktu Meta terakhir, tandai laba sementara dan tahan rekomendasi |
| U24 | Sinkron Meta dijalankan ulang setelah pemulihan CSV | Belanja yang sama tercatat sekali. Sertakan iklan tanpa order. Cocokkan biaya dengan Ads Manager |

> Bukti rilis • Simpan rekaman layar, daftar ID uji tersamarkan, waktu penerimaan dan perubahan, serta catatan perbedaan. Hasil uji aktual diisi setelah implementasi.

## 22. ERD • Pelanggan dan transaksi

Satu kontak dapat kembali berkali-kali. Percobaan checkout boleh berhenti tanpa order. Sebuah order juga boleh muncul langsung. Diagram ini menyederhanakan relasi agar jalur data utama dapat dibaca tanpa seluruh atribut teknis.

```mermaid
erDiagram
    contacts |o--o{ intents : "contact_id"
    intents |o--o| orders : "intent_id"
    contacts ||--o{ identities : "contact_id"
    identities ||--o{ consent_log : "identity_id"
    orders ||--o{ order_items : "order_id"
    orders ||--o{ payments : "order_id"
    order_items ||--o{ refund_lines : "item_id"
    payments |o--o{ refunds : "payment_id"
    refunds ||--o{ refund_lines : "refund_id"
```

### Kunci pembacaan

- Pelanggan memiliki satu atau lebih identitas bila teridentifikasi. Bukti izin melekat pada nomor atau alamat yang dituju. Jangan menggabungkan profil secara otomatis hanya karena nama mirip.
- Order adalah dasar hitung penjualan. Tabel pembayaran menyimpan percobaan dan perubahan status. Baris item menjadi dasar peringkat SKU dan HPP historis. Refund dialokasikan ke item terkait.
- Satu intent dapat membentuk maksimal satu order. Order tanpa intent valid tetap ditampilkan. Jika identitas belum jelas, order tetap tercatat di keuangan dan dijauhkan dari broadcast.

> Diagram lengkap dan kamus data tersedia di [ERD-NgajiGaes.md](ERD-NgajiGaes.md). Tiap entitas memakai id sebagai kunci utama. Garis pada diagram ringkas menunjukkan hubungan logis pilihan.

## 23. ERD • Peluang dan pengiriman

Kartu peluang menghubungkan kontak dengan transaksi. Catatan pengiriman dipisah dari bukti status agar percobaan ulang tidak terlihat sebagai penerima baru.

```mermaid
erDiagram
    contacts ||--o{ deals : "contact_id"
    deals ||--o{ stage_history : "deal_id"
    deals |o--o{ recipients : "deal_id"
    workflows ||--o{ runs : "workflow_id"
    runs ||--o{ recipients : "run_id"
    identities ||--o{ recipients : "identity_id"
    recipients ||--o{ messages : "recipient_id"
    messages |o--o{ message_events : "message_id"
    identities ||--o{ message_events : "identity_id"
```

### Perjalanan satu penawaran

1. Pilih aturan produk asal dan tujuan. Buat satu kartu per kombinasi transaksi asal dan penawaran. Lacak perubahan tahap secara terpisah.
2. Setiap pelaksanaan mengikat versi alur. Saat ada langkah pesan, simpan daftar calon penerima dan alasan pengecualian.
3. Satu penerima bisa mendapat beberapa langkah yang diizinkan. Simpan bukti pengiriman, respons serta kegagalan. Hubungkan order tujuan sebagai hasil satu kartu saja.

Profil kontak menampilkan urutan checkout, pesanan, produk yang dimiliki, total belanja bersih, izin, pesan, komplain dan tugas terbuka. Setiap peristiwa dapat dibuka ke detailnya sesuai izin petugas.

> Kontrol audit • Setiap pesan harus bisa ditelusuri ke pemicu, versi aturan, penerima, bukti izin, pemeriksaan terakhir dan hasil dari penyedia. Balasan tanpa referensi pesan tetap bisa dicatat pada identitas pengirim.

## 24. ERD • Iklan, eksperimen dan keputusan

Satu produk bisa diuji beberapa kali. Satu iklan dapat dikaitkan dengan eksperimen melalui tabel penghubung. Perhitungan belanja memakai baris harian agar laporan rentang tanggal tidak menambah total dua kali.

```mermaid
erDiagram
    products ||--o{ experiments : "product_id"
    experiments ||--o{ experiment_ads : "experiment_id"
    ads ||--o{ experiment_ads : "ad_id"
    experiments |o--o{ suggestions : "experiment_id"
    rules ||--o{ suggestions : "rule_id"
    ads |o--o{ suggestions : "ad_id"
    suggestions ||--o{ decisions : "suggestion_id"
    ads ||--o{ ad_insights : "ad_id"
    ad_insights ||--o{ ad_allocations : "insight_id"
```

### Hubungan ke keuangan

- Alokasi belanja ke produk menggunakan pemetaan eksplisit. Jika kampanye mencakup beberapa SKU, pemilik menetapkan bobot atau membiarkannya belum teralokasi. Total bisnis tetap memuat seluruh belanja.
- Riwayat sentuhan dan kredit terhubung ke order. Perubahan materi atau aturan harus menyimpan versi agar periode lama dapat direkonstruksi.
- Setiap saran menyimpan versi aturan, konteks produk, bukti metrik dan tanggal evaluasi. Keputusan mencatat diterima, ditolak atau ditunda, alasan, perubahan aktual dan hasil peninjauan.

> Cakupan ERD • Kelima diagram menyoroti jalur utama. Berkas Mermaid lengkap mencakup akses, konektor, keuangan, versi target, izin, pemetaan produk dan kendali audit. Skema merupakan rancangan logis untuk ditinjau sebelum migrasi database.

## 25. ERD • Versi dan cabang pipeline

Pisahkan diagram yang disusun pemilik dari perjalanan pelanggan yang sedang berlangsung. Letak blok hanya mengatur tampilan. Pilihan cabang pada garis menentukan tindakan berikutnya.

```mermaid
erDiagram
    pipelines ||--o{ workflows : "pipeline_id"
    workflows ||--o{ steps : "workflow_id"
    workflows ||--o{ runs : "workflow_id"
    steps ||--o{ flow_edges : "from_step_id"
    runs ||--o{ flow_tokens : "run_id"
    steps ||--o{ flow_tokens : "current_step_id"
    flow_tokens ||--o{ flow_history : "token_id"
    flow_edges |o--o{ flow_history : "edge_id"
    deals |o--o{ flow_tokens : "deal_id"
```

### Membaca diagram

- **Definisi.** Satu pipeline memiliki banyak versi. Setiap langkah menyimpan tipe, posisi dan konfigurasi. Tabel flow_edges menyimpan langkah asal dan tujuan, label cabang serta syarat. Diagram ringkas hanya memperlihatkan relasi asal.
- **Eksekusi.** Setiap pemicu unik menghasilkan satu run. Setiap peserta mengikuti satu jalur aktif dengan langkah saat ini, batas waktu dan status tunggu. Peluang tetap dapat dipantau sebelum ada nomor WA.
- **Audit.** Riwayat mencatat langkah, cabang yang dipilih, waktu dan alasan. Saat server menyala ulang, pekerja melanjutkan dari posisi tersimpan dan memeriksa status terakhir sebelum bertindak.

> Contoh • Dua pelanggan berada pada langkah tunggu yang sama. Ketika salah satunya melunasi pesanan, hanya pengingat miliknya yang dibatalkan. Pelanggan lain tetap mengikuti jadwal masing-masing.

## 26. ERD • Akun Meta dan biaya iklan

Meta memasok data penayangan dan belanja. Scalev memasok transaksi lunas. Hubungkan keduanya hanya jika jejak iklan dapat ditelusuri ke order. Biaya tetap masuk laporan bisnis meskipun tidak ada pembelian.

```mermaid
erDiagram
    connections ||--o{ ad_accounts : "connection_id"
    ad_accounts ||--o{ ad_campaigns : "account_id"
    ad_campaigns ||--o{ ad_sets : "campaign_id"
    ad_sets ||--o{ ads : "adset_id"
    ads ||--o{ ad_insights : "ad_id"
    sync_runs ||--o{ ad_insights : "source_run_id"
    connections ||--o{ sync_runs : "connection_id"
    ad_accounts ||--o{ ad_period_metrics : "account_id"
    ad_accounts ||--o{ ad_reconciliations : "account_id"
```

### Tiga pemeriksaan sebelum rilis

- **U25 • Laporan lengkap.** Cocokkan tujuh hari tutup dengan Ads Manager pada akun dan zona waktu yang sama. Simulasikan halaman kedua gagal. Total parsial tidak boleh menggantikan total lengkap sebelumnya.
- **U26 • Tingkat laporan.** Ambil jangkauan dan frekuensi tujuh hari langsung pada tingkat yang dipilih. Menambah data rentang atau membuka tingkat kampanye tidak mengubah total belanja harian.
- **U27 • Jejak order.** Uji satu order dengan ID iklan valid, satu tanpa ID dan satu dibantu WA. Hitung masing-masing sekali. Bila ID ambigu, tahan saran per iklan dan tampilkan jumlah tanpa atribusi.

> Lingkup • Hermes menyiapkan akses pelaporan. Tidak ada perintah untuk mengubah budget, menayangkan iklan, mengirim konversi atau mengunggah data pelanggan. Lihat Brief Hermes dan PRD Frontend untuk detail pelaksanaan.

## 27. Keputusan sebelum implementasi

Pemilik dan pengembang dapat memakai daftar ini pada sesi penyiapan. Bukti yang dibutuhkan cukup berupa contoh tersamarkan atau hasil pengujian internal. Jangan mengirim token API atau data pribadi melalui dokumen.

| Perlu dipastikan | Usulan sambil menunggu verifikasi |
|---|---|
| Formulir Scalev, izin baca API, histori dan event | Uji event nyata tersamarkan. Pisahkan checkout terhenti dan order belum lunas |
| Sesi WooWa Eco, callback, batas kirim dan STOP | Cocokkan webhook masuk dengan nomor uji, ID pesan dan Get Report bila tersedia. Matikan pengiriman ganda |
| Akun iklan Meta, mata uang, zona waktu, ID kampanye dan iklan | Hermes memasang Meta Ads Insights dengan akses baca. Rekonsiliasi tujuh hari dan uji pelacakan sampai order Scalev |
| SKU aktif, bundel, biaya, refund dan sumber pencairan | Digital sekali bayar. HPP kosong perlu konfirmasi meskipun akhirnya nol |
| Target, pagu, kapasitas tes, batas rugi dan akses staf | Target omzet paid per bulan WIB. Pemilik menetapkan nilai dan pengguna |
| VPS, domain dan operasi | Periksa kapasitas, TLS, cadangan dan uji pemulihan sebelum produksi |

### Dokumentasi rujukan

- [1. Scalev • Mengaktifkan webhook dan persyaratan paket](https://dev.scalev.com/docs/enabling-webhooks)
- [2. Scalev • Perekaman checkout intent, status dan recovery URL](https://dev.scalev.com/docs/checkout-intents)
- [3. Scalev • Jenis event, urutan pembayaran dan duplikasi](https://dev.scalev.com/docs/webhook-events)
- [4. Scalev • Daftar order bisnis dan pilihan kolom](https://dev.scalev.com/reference/listorders)
- [5. WooWa • Varian layanan dan dokumentasi API](https://woo-wa.com/api-documentation/)
- [6. WooWa • Tutorial webhook untuk layanan Eco](https://woo-wa.com/tutorial-integrasi-webhook-woowa-eco/)
- [7. WhatsApp • Kebijakan pesan bisnis, izin dan template](https://business.whatsapp.com/policy)
- [8. Meta • Ads Insights API dan izin baca](https://developers.facebook.com/docs/marketing-api/insights/)
- [9. Scalev • Verifikasi webhook dan pemrosesan event](https://dev.scalev.com/docs/sell-subscription-software-with-scalev)
- [10. Scalev • API key dan rahasia verifikasi webhook](https://dev.scalev.com/docs/authentication-with-api-key)
- [11. Scalev • Ad Funnel dalam dashboard Scalev](https://tutorial.scalev.com/funnel-analysis/)
- [12. Scalev • Data yang tersedia lewat Web Analytics API](https://dev.scalev.com/docs/web-analytics)
- [13. Meta • Kolom laporan dan tingkat pengelompokan](https://developers.facebook.com/docs/graph-api/reference/adaccount/insights/)
- [14. Meta • Otorisasi aplikasi pemasaran](https://developers.facebook.com/docs/marketing-api/overview/authorization/)
- [15. Meta • Identitas akun iklan, zona waktu dan mata uang](https://developers.facebook.com/docs/marketing-api/reference/ad-account/)

Sumber internal meliputi konfirmasi pemilik, menu WooWa Eco pada tangkapan layar dan struktur arsip produk. Tidak ada rahasia akun atau angka kinerja aktual di dokumen ini.
