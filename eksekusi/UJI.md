# Matriks penerimaan NgajiGaes

Daftar untuk aplikasi yang akan dibangun. Bukti dari demo statis tidak meluluskan hasil implementasi. Tahap menunjukkan penanggung jawab utama. Uji ulang bila dependensi terkait berubah atau saat P7. Setiap ID memiliki kriteria lengkap di dokumen sumber.

Isi status dengan Belum diuji, Lulus, Gagal atau Terhambat. Isi bukti dengan lingkungan, tanggal, hasil yang terukur dan lokasi log atau tangkapan layar. Untuk uji yang memerlukan akun nyata, tulis hasil simulasi di kolom bukti dan biarkan status belum lulus sampai validasi sumber selesai.

## Bisnis dan integrasi

[Lihat kriteria lengkap](../PRD-NgajiGaes.md)

| ID | Tahap | Skenario | Hasil wajib | Status | Bukti |
|---|---|---|---|---|---|
| U01 | P2 | Event ganda, urutan terbalik, paid lalu settled | Satu penjualan dan satu kartu menang. Status dana terbaru bertahan | Lulus lokal (simulasi) | `tests/integration/scalev-apply.test.ts` U01a–d (PostgreSQL): ID ganda, payload sama beda ID, paid→settled, urutan terbalik; satu penjualan, satu job pascapembelian. Replay lokal tersintetis, belum ada event Scalev nyata. |
| U02 | P5 | Form terhenti, lalu aktif kembali atau menjadi order | Pemulihan dibatalkan. Order baru tetap belum menyumbang omzet | Belum diuji | — |
| U03 | P6 | Sudah bayar tepat sebelum antrean mengirim | Pemeriksaan terakhir membatalkan pesan. Jika API gagal, pengiriman ditahan | Belum diuji | — |
| U04 | P6 | Nomor sama dalam dua format, STOP saat broadcast | Satu penerima. Hentikan sisa antrean lintas kampanye dan simpan bukti | Belum diuji | — |
| U05 | P6 | Timeout setelah permintaan dikirim ke WooWa | Status belum diketahui. Tidak ada percobaan ganda sebelum verifikasi | Belum diuji | — |
| U06 | P3 | Dua item, diskon order, refund sebagian bulan depan | Total item cocok. Refund mengurangi bulan berikutnya. Pencairan tidak menambah omzet | Belum diuji | — |
| U07 | P5 | Pelanggan punya produk tujuan lewat bundel | Tidak ada promosi produk yang sama. Order upgrade hanya menambah nilai aktual | Belum diuji | — |
| U08 | P4 | Order Rp100 ribu dibantu iklan dan WA | Total bisnis Rp100 ribu, sumber utama satu, bantuan WA terlihat terpisah | Belum diuji | — |
| U09 | P3 | Target 90 juta, aktual 42 juta pada hari 15/30 | Pencapaian 46,67%, perlu Rp3,2 juta per hari. Akhir bulan tidak membagi nol | Belum diuji | — |
| U10 | P3 | Belanja kosong, data tertunda atau HPP belum diisi | Laba ditandai sementara dan saran kenaikan ditahan. Nol sah dibedakan dari kosong | Belum diuji | — |
| U11 | P7 | CPA memenuhi syarat naik tetapi pagu habis | Peringatan pagu menang. Tidak ada perubahan platform | Belum diuji | — |
| U12 | P2 | CS membuka URL keuangan atau ekspor toko lain | Akses ditolak server. Kejadian tercatat tanpa membocorkan data | Lulus lokal (simulasi) | `tests/integration/akses-toko.test.ts` (rute HTTP, mode test, PostgreSQL, login CS sungguhan): `?store_id=store-b` dan header `x-store-id` pada orders, overview, exports → 403 `FORBIDDEN_STORE` + `access.denied` tanpa PII; `POST /session/store` ke toko tanpa grant (dan toko tidak ada) → 403 identik; CS ke ekspor → 403 tanpa data dan tanpa CSV. API keuangan baru di P3: dicek lewat izin `finance.read`/`orders.mark_paid` dan ekspor. |
| U13 | P7 | Impor ulang file yang sama dan pulihkan cadangan | Nilai tetap sama, histori tidak memicu pengiriman dan opt-out diverifikasi ulang | Belum diuji | — |
| U14 | P3 | Satu produk aktif dan tes materi masih berjalan | Produk tetap aktif dan muncul di filter tes. Belanja tidak terhitung dua kali | Belum diuji | — |
| U15 | P2 | Buka dua layar dengan filter toko berbeda. Masukkan 100 event Scalev | Minimal 95 perubahan terlihat dalam 10 detik sejak diterima server pada layar yang sesuai. Filter tetap aktif dan tidak ada kebocoran antartoko | Lulus lokal (simulasi) | `tests/integration/live-u15.test.ts` (`PgSource`, dua pelanggan store-demo dan store-b, 100 event valid lewat webhook → `applyInboxEvent`, diukur dari diterima server sampai frame `change`): 3 run, 100/100 dalam 10 dtk, p50 ≈ 20 ms, p95 ≈ 24 ms, maks ≈ 52 ms, nol kebocoran. Replay lokal, bukan koneksi Scalev nyata. Filter layar di sisi klien tidak ikut diukur. |
| U16 | P2 | Putuskan koneksi layar lalu bayar satu order | Indikator tertunda muncul. Saat terhubung ulang, layar mengejar perubahan sekali tanpa muat ulang manual | Lulus lokal (simulasi) | `tests/unit/live-client.test.ts` (klien: putus → Tertunda → `?after=` → Langsung) dan `tests/integration/live-stream.test.ts` (Last-Event-ID, kejar tepat sekali, tanpa duplikasi). |
| U17 | P2 | Lewatkan satu webhook dan kirim ulang setelah sinkron API | Rekonsiliasi memulihkan order. Event susulan tidak menggandakan omzet atau pesan | Lulus lokal (simulasi) | `tests/integration/scalev-rekonsiliasi.test.ts` (webhook terlewat dipulihkan rekonsiliasi, event susulan tidak menggandakan omzet). Sumber API baca memakai `FakeScalevSource`, belum Scalev nyata. Keputusan pemilik 16 Des 2026: rekonsiliasi membuat tepat 1 job pascapembelian bila paid_at ≤ 24 jam (env `RECONCILE_POSTPURCHASE_MAX_AGE_HOURS`); webhook susulan dan rekonsiliasi kedua tetap 1; order lebih tua 0 job + audit `postpurchase.skipped_age`; backfill 0 job (4 kasus di berkas uji yang sama). |
| U18 | P5 | Pemilik menyalin alur, mengubah timer, menyambung cabang dan membuka ulang draf | Posisi, syarat dan koneksi tersimpan. Simulasi menyorot jalur yang benar tanpa mengirim pesan | Belum diuji | — |
| U19 | P5 | Buat siklus, cabang tanpa tujuan atau blok pesan tanpa template | Aktivasi ditolak dengan penanda blok. Versi aktif sebelumnya tetap berjalan | Belum diuji | — |
| U20 | P5 | Ubah jeda 60 menjadi 90 menit ketika pelanggan lama sedang menunggu | Pelanggan lama mengikuti 60 menit, yang baru 90 menit. Keduanya berhenti jika lunas sebelum pengingat | Belum diuji | — |
| U21 | P5 | Jeda alur, cabut izin, lalu lanjutkan | Pesan dibatalkan, alasan dapat ditelusuri. Mengembalikan versi sebelumnya tidak menghidupkan pesan | Belum diuji | — |
| U22 | P6 | Webhook WooWa masuk dua kali atau tidak memiliki bukti status sampai | Balasan yang sama hanya tercatat sekali. Status tanpa bukti tetap tidak diketahui | Belum diuji | — |
| U23 | P4 | Akses Meta gagal saat Scalev masih menerima order | Omzet dan CRM tetap aktif. Tampilkan waktu Meta terakhir, tandai laba sementara dan tahan rekomendasi | Belum diuji | Simulasi saja: skenario Meta tertunda di /pengaturan; omzet tetap, laba sementara, saran ditahan (lihat F06). Konektor Meta asli belum ada |
| U24 | P4 | Sinkron Meta dijalankan ulang setelah pemulihan CSV | Belanja yang sama tercatat sekali. Sertakan iklan tanpa order. Cocokkan biaya dengan Ads Manager | Belum diuji | — |
| U25 | P4 | Laporan lengkap | Cocokkan tujuh hari tutup dengan Ads Manager pada akun dan zona waktu yang sama. Simulasikan halaman kedua gagal. Total parsial tidak boleh menggantikan total lengkap sebelumnya. | Belum diuji | — |
| U26 | P4 | Tingkat laporan | Ambil jangkauan dan frekuensi tujuh hari langsung pada tingkat yang dipilih. Menambah data rentang atau membuka tingkat kampanye tidak mengubah total belanja harian. | Belum diuji | — |
| U27 | P4 | Jejak order | Uji satu order dengan ID iklan valid, satu tanpa ID dan satu dibantu WA. Hitung masing-masing sekali. Bila ID ambigu, tahan saran per iklan dan tampilkan jumlah tanpa atribusi. | Belum diuji | — |

## Frontend

[Lihat kriteria lengkap](../PRD-Frontend-NgajiGaes.md)

| ID | Tahap | Skenario | Hasil wajib | Status | Bukti |
|---|---|---|---|---|---|
| F01 | P1 | Pemilik membuka ringkasan | Menemukan gap, kebutuhan harian, penyebab dan bukti transaksi dalam dua menit | Lulus lokal (simulasi) | lokal demo 16 Des 2026, `npm run test:e2e` 67/67 · `tests/e2e/p1-ringkasan.spec.ts` (angka kontrol Rp52.007.000, 523 order, 65,0%, Rp1.749.563/hari, tren sebagai tabel, ganti periode, muat ulang) · `bukti/P1/ringkasan-*.png`. Batas dua menit belum diuji dengan pengguna |
| F02 | P1 | Klik 24 order dengan beberapa item | Muncul 24 ID unik. Ekspor sesuai cakupan. Kembali mempertahankan filter dan posisi | Lulus lokal (simulasi) | lokal demo 16 Des 2026, `npm run test:e2e` 67/67 · `tests/e2e/p1-order.spec.ts` (ID unik, ekspor 523 baris sesuai filter, kembali mempertahankan tab/halaman, detail order) · `bukti/P1/data-*.png`, `detail-order-*.png`. Data demo satu item per order; kasus multi-item menunggu P2/P3 |
| F03 | P3 | Target Rp90 juta, aktual Rp42 juta di hari 15/30 | 46,67%, tertinggal Rp3 juta, perlu Rp3,2 juta per hari. Akhir bulan aman dari pembagian nol | Belum diuji | — |
| F04 | P3 | Paid lalu settled, refund lintas bulan | Pendapatan satu kali, dana berubah status, refund masuk pada bulan refund | Belum diuji | — |
| F05 | P4 | Iklan A dan B pada contoh FE07 | Total Rp500 ribu, 6 paid, CPA Rp83.333, ROAS 1,20×. Iklan tanpa paid tetap terlihat | Belum diuji | — |
| F06 | P4 | Meta gagal, Scalev menerima order | Omzet berubah tanpa refresh, waktu Meta tetap akurat, laba sementara dan kenaikan budget ditahan | Belum diuji | Simulasi saja: `tests/e2e/p1-meta-tertunda.spec.ts` (banner 21.30 WIB, badge Sementara, keputusan iklan ditahan) · `bukti/P1/meta-tertunda-*.png`. Omzet real-time (SSE) dan Meta asli belum ada |
| F07 | P4 | Tingkat iklan berganti | Reach serta frekuensi sesuai tingkat dan periode, biaya tidak ganda. Atribusi ambigu ditandai | Belum diuji | — |
| F08 | P3 | Produk aktif menguji materi | Tampil di kedua filter terkait, tanpa menghitung ulang biaya | Belum diuji | — |
| F09 | P5 | Editor via keyboard dan sentuh | Dapat menyusun, menyimpan, membuka ulang, menyambung cabang dan memperbaiki kesalahan tanpa harus menyeret | Belum diuji | — |
| F10 | P5 | Simulasi pembayaran dan STOP | Jalur benar disorot, pesan dibatalkan, tidak ada panggilan produksi atau perubahan CRM | Belum diuji | — |
| F11 | P5 | Revisi 60 menit ke 90 menit | Versi lama dan baru terlihat di Pantau. Timer lama tidak berubah. Konflik edit tidak menimpa draf | Belum diuji | — |
| F12 | P6 | Broadcast dan klik ganda | Jumlah calon sesuai alasan pengecualian. Hanya satu pekerjaan terbentuk. Status tak diketahui tidak ditandai sampai | Belum diuji | — |
| F13 | P2 | CS membuka URL keuangan atau ekspor toko lain | Akses ditolak tanpa data sensitif di respons, penyimpanan atau cache | Lulus lokal (simulasi) | Sama dengan U12: `tests/integration/akses-toko.test.ts` + batas peran di `tests/unit/api-*.test.ts` dan `tests/e2e/p1-akses.spec.ts` (`bukti/P1/akses-ditolak-*.png`). Respons 403 tidak memuat data, header unduhan atau CSV; audit tanpa email, telepon atau nomor order. |
| F14 | P2 | SSE putus dan tersambung kembali | Perubahan dikejar sekali, filter dan draf bertahan, indikator kembali sehat setelah berhasil | Lulus lokal (simulasi) | `tests/unit/live-client.test.ts` F14/U16 + `tests/integration/live-stream.test.ts`. Perilaku di browser nyata belum direkam e2e. |
| F15 | P1 | Layar 320, 390, 768, 1280 dan 1440 piksel | Tidak ada teks terpotong atau scroll horizontal seluruh halaman. Tabel dan kanvas tetap dapat digunakan | Lulus lokal (simulasi) | lokal demo 16 Des 2026, `npm run test:e2e` 67/67 · `tests/e2e/p1-responsif.spec.ts` 320/390/768/1024/1280/1440 tanpa scroll horizontal, menu ponsel buka/Escape · `bukti/P1/*-390.png`, `*-1440.png` |
| F16 | P3 | Data nol, null, sementara dan parsial | Keempat kondisi terlihat berbeda di kartu, grafik, tabel dan ekspor | Belum diuji | — |

## Hermes dan Meta

[Lihat kriteria lengkap](../BRIEF-HERMES-META-ADS.md)

| ID | Tahap | Skenario | Hasil wajib | Status | Bukti |
|---|---|---|---|---|---|
| H01 | P4 | Token baca dan akun pilihan | Identitas sesuai, akun di luar cakupan ditolak, tidak ada operasi modifikasi iklan | Belum diuji | — |
| H02 | P4 | Bandingkan tujuh hari tutup | Samakan akun, zona, mata uang, tingkat, filter dan waktu ekstraksi. Spend cocok sampai presisi sumber. Impresi dan klik cocok setelah pembaruan stabil. Selisih belum selesai memblokir kelulusan | Belum diuji | — |
| H03 | P4 | Iklan tanpa order dan iklan dihentikan | Keduanya tetap menyumbang biaya pada hari yang relevan | Belum diuji | — |
| H04 | P4 | Ambil dua kali dan koreksi satu nominal | Total tetap saat diulang. Koreksi mengganti satu baris dan meninggalkan audit | Belum diuji | — |
| H05 | P4 | Halaman kedua gagal, token dicabut atau kuota habis | Status akurat, snapshot lengkap tetap tersedia, rekomendasi terkait ditahan, tidak ada loop permintaan | Belum diuji | — |
| H06 | P4 | Tujuh hari dan dua tingkat agregasi | Reach dan frequency sesuai respons periode. Belanja tidak naik saat melihat tingkat lain | Belum diuji | — |
| H07 | P4 | Order dengan ID, tanpa ID, ambigu dan dibantu WA | Satu penjualan per order, kelompok tanpa atribusi terlihat, tidak ada join berdasarkan nama | Belum diuji | — |
| H08 | P4 | Impor darurat CSV lalu API pulih | Ada persetujuan dan jejak sumber. Angka Meta menggantikan cakupan yang sama tanpa penjumlahan | Belum diuji | — |
| H09 | P4 | Hitungan simulasi | Spend Rp300.000, 20.000 impresi, 400 klik tautan, 6 paid, penjualan bersih teratribusi Rp600.000 menghasilkan CTR 2%, CPC Rp750, CPM Rp15.000, CPA Rp50.000 dan ROAS 2,00× | Belum diuji | — |
| H10 | P4 | Periksa keamanan dan pemulihan | Token tidak muncul di browser, Git, log atau ekspor. Rotasi dan pemulihan teruji tanpa merusak data Scalev | Belum diuji | — |

