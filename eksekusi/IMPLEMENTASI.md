# Eksekusi aplikasi NgajiGaes

Gunakan bersama [CLAUDE.md](../CLAUDE.md), [brief desain](../BRIEF-DESIGN.md), [status](STATUS.md) dan [uji penerimaan](UJI.md). P0–P7 adalah urutan pekerjaan pengembangan lokal untuk memecah rilis dalam PRD bagian 19. Status siap lokal, validasi sumber nyata dan izin rilis dicatat terpisah.

## Cara menjalankan dari folder proyek

Ekstrak seluruh paket termasuk folder tersembunyi `.claude/`. Buka terminal di folder yang berisi `CLAUDE.md`. Perintah pertama memeriksa paket tanpa mengambil data eksternal. Perintah kedua membuka Claude Code.

```sh
python3 eksekusi/periksa.py
claude
```

Di sesi Claude Code, jalankan **satu** pilihan. Ini perintah proyek di dalam Claude Code.

| Pilihan | Cakupan |
|---|---|
| `/ngajigaes mulai` | Buat fondasi dan alur utama P0–P1, jalankan dan uji |
| `/ngajigaes lanjut` | Cek kemajuan dan kerjakan tahap lokal berikutnya |
| `/ngajigaes P4` | Fokus pada tahap tertentu dari P0 sampai P7 beserta prasyarat |
| `/ngajigaes semua` | Kerjakan semua tahap lokal yang bisa diselesaikan tanpa akses eksternal |
| `/ngajigaes status` | Periksa kemajuan tanpa mengubah berkas |
| `/ngajigaes uji` | Jalankan tes lokal yang tersedia dan catat hasil |

Jika perintah belum dikenali, pastikan sesi dimulai di akar proyek dan folder tersembunyi ikut diekstrak. Bisa langsung tempel prompt berikut dalam percakapan Claude Code.

> Baca CLAUDE.md, BRIEF-DESIGN.md dan eksekusi/IMPLEMENTASI.md. Pertahankan visual prototype/index.html yang saya setujui. Implementasikan P0–P1 dalam app/ menggunakan data simulasi. Jalankan aplikasi, buka di browser, cocokkan dengan acuan desktop dan ponsel, perbaiki selisih, dan catat hasil di eksekusi/STATUS.md serta eksekusi/UJI.md. Lanjutkan sampai bisa saya coba. Jangan melakukan deploy, mengubah iklan atau mengirim pesan sungguhan.

Format proyek mengacu pada [instruksi proyek Claude Code](https://code.claude.com/docs/en/memory) dan [skill yang dipanggil pengguna](https://code.claude.com/docs/en/skills). Tidak ada hook otomatis, perluasan izin atau pengiriman dokumen ke pihak lain oleh skrip pemeriksaan.

## A. Struktur dan keputusan teknis awal

Stack berikut merupakan pilihan awal bila membuat aplikasi dari nol. Periksa lingkungan, kompatibilitas dependensi dan lockfile sebelum mengunci versi. Catat pilihan final dalam `app/README.md`. Gunakan versi stabil yang kompatibel. Jika ada implementasi lain yang memenuhi kontrak, pertahankan dan catat pemetaan berkas.

```text
app/
  src/app/                 rute web dan api/v1, pemisahan area login dan internal
  src/components/          shell, filter, chart, table, forms, dialog, editor
  src/features/            overview, orders, finance, targets, products, ads, crm
  src/domain/              rumus, izin, validasi alur dan aturan keputusan murni
  src/server/              sesi, repository, transaksi, konektor, ekspor, SSE
  src/demo/                adaptor sintetis khusus server dan jam tetap
  workers/                 inbox, outbox, timer, rekonsiliasi dan sinkron
  db/migrations/           migrasi berurutan dan indeks
  tests/                   unit, contract, integration, e2e, visual
  .env.example             hanya nama konfigurasi dan nilai lokal aman
  README.md                instalasi, operasi, diagnosis, backup dan pemulihan
bukti/P1/                  hasil aplikasi baru dengan data uji
```

- Satu aplikasi Next.js App Router dan TypeScript strict. React untuk UI, CSS Modules dan variabel dari [tokens.css](desain/tokens.css). Gunakan SVG untuk grafik sederhana. Untuk editor, pilih pustaka graf yang mendukung node kustom, port, pan, zoom dan kontrol keyboard. Tampilan akhir mengikuti brief.
- Validasi skema input dan keluaran pada batas API. Pisahkan fungsi bisnis dari komponen React dan handler HTTP. Gunakan login berbasis pustaka sesi terpelihara. PostgreSQL menyimpan riwayat, revisi, inbox, outbox dan pekerjaan. Gunakan transaksi dan migrasi SQL berversi. Worker hidup terpisah dari proses web. Hindari timer berumur panjang dalam request web.
- P0–P1 harus bisa didemokan tanpa akun eksternal, Docker atau PostgreSQL. Gunakan repository sintetis dan sesi demo terbatas pada loopback. P2 menambahkan basis data pengujian tersendiri. Jangan memilih database lain yang kebetulan berjalan di mesin pengguna. Bila dependensi terhambat, lanjutkan modul yang independen dan dokumentasikan bagian tertahan.
- Buat skrip npm di `app/package.json` untuk `dev`, `build`, `start`, `lint`, `typecheck`, `test` dan `test:e2e`. Tambahkan `db:migrate`, `db:seed:test`, `worker` dan `test:integration` ketika mengerjakan P2. Siapkan lockfile dan verifikasi `npm ci` pada instalasi bersih. Ini target perintah untuk aplikasi yang akan dibangun.
- Pisahkan `APP_MODE=demo|test|live`, `DATABASE_URL`, `SESSION_SECRET`, `WOOWA_SEND_ENABLED=false`, `CONNECTORS_ENABLED=false` dan referensi rahasia server. Cegah mode demo/test memanggil provider, meskipun flag keliru. Gagalkan startup live jika konfigurasi wajib hilang. Jangan beralih diam-diam ke demo. Jangan menyertakan rahasia pada URL, atribut publik, bundle, log, screenshot atau repositori.

### Kontrak yang dipakai lintas tahap

Gunakan tabel endpoint di [PRD frontend bagian 10](../PRD-Frontend-NgajiGaes.md). Tambahan endpoint detail order, login dan sesi memakai konvensi API yang sama atau pustaka sesi yang dipilih. Kembalikan scope, izin, waktu sumber, revisi, filter efektif, total dan cursor bila relevan. Kirim ID dan nilai uang sebagai string, hitungan sebagai angka, tanggal bertanda zona. Nilai hilang berupa null dengan alasan. Gunakan bilangan bulat 64 bit untuk rupiah dan desimal presisi tetap untuk biaya sumber yang pecahan.

Untuk operasi tulis, validasi izin dan cakupan di server. Gunakan pemeriksaan revisi untuk edit dan kunci idempotensi untuk aksi berdampak. Deduplikasi per operasi, pengguna dan cakupan. Simpan audit aman. Tolak kunci yang sama dengan payload berbeda. Bedakan 401, 403, 409, 422, 429 dan gangguan penyedia. Atur cache privat per izin dan keluarkan informasi pribadi dari URL. Gunakan adapter `Clock` agar hari pertama, hari terakhir, jatuh tempo dan retry bisa diuji tanpa menunggu waktu nyata.

## B. Tahap dan bukti selesai

### P0 · Fondasi dan tampilan dasar

**Baca** PRD utama 01–03 dan 18, PRD frontend 1–3 dan 11, brief desain 1–4.

1. Jalankan pemeriksaan paket. Inspeksi teknologi yang tersedia. Buat proyek di `app/` tanpa menimpa prototipe. Sediakan konfigurasi aman, lint, pemeriksaan tipe, test runner dan Playwright. Tambahkan aturan ignore untuk rahasia, dependensi, build dan bukti privat.
2. Buat `AppShell`, `Sidebar`, `PageHeader`, `SourceHealth`, `DateFilter`, `MetricCard`, `TrendChart`, `GoalCard`, `DataTable`, `StatusBadge` dan `Dialog`. Masukkan logo, font lokal dan ilustrasi. Sambungkan hanya navigasi yang berfungsi, tandai rute tertunda di status pekerjaan.
3. Buat sesi demo Pemilik dengan tombol “Masuk ke simulasi”. Gunakan data server dari [demo.json](../prototype/data/demo.json). Sediakan skenario peran CS, marketing, keuangan dan pengamat untuk tes. Sesi simulasi tidak memberi akses ke data produksi.
4. Sediakan format IDR, persen, tanggal dan zona. Buat tipe dan adaptor pengganti sumber. Cegah pembacaan file lokal berdasarkan input pengguna. Pisahkan data mentah dari objek aman yang boleh dikembalikan.

**Bukti**. Proyek berjalan lokal dari instruksi di README aplikasi, tipe dan lint bersih. Sesi demo terbuka dan dapat keluar. Tidak ada permintaan ke Scalev, Meta atau WooWa. Ambil bukti desktop dan ponsel lalu langsung kerjakan P1.

### P1 · Alur yang pertama dicoba pemilik

**Rute** FE01, FE02, FE07, FE12 dan bagian FE13 untuk simulasi. Baca PRD frontend 4, 6, 9 dan 10.

1. Implementasikan `GET /api/v1/me`, `/overview`, `/orders`, `/orders/{id}`, `/ads/insights`, `/integrations` di bawah prefiks yang sama. Gunakan [overview](../prototype/data/api/overview.json), [Meta tertunda](../prototype/data/api/overview-meta-stale.json) dan [iklan](../prototype/data/api/ads-insights.json) sebagai pembanding. Hitung ulang dari data mentah saat filter berubah.
2. Login → Ringkasan → Omzet lunas → daftar order terfilter → satu ID → produk, kontak sesuai izin dan iklan bila teratribusi. Klik kembali memulihkan filter, urutan dan posisi. Aktifkan pencarian, perbandingan rentang, pemilihan metrik dan ekspor CSV aman sesuai seluruh filter.
3. Belanja iklan → tabel seluruh iklan → detail CTR, CPC, frekuensi, CPA, ROAS dan bukti order. Tampilkan biaya tanpa order dan jumlah tanpa atribusi. Simulasikan Meta tertunda dari Pengaturan. Tahan saran dan tandai laba sementara. Pastikan perubahan order simulasi tetap terlihat.
4. Tambahkan edit target lokal dengan pratinjau. Tampilkan jumlah harian menurut hari selesai. Aksi lain yang belum siap diarahkan ke detail relevan tanpa tombol palsu. P3 memindahkan revisi dan biaya ke database.
5. Uji tanpa cache dan melalui refresh. Buat pengujian browser langsung terhadap aplikasi baru. Pakai galeri sebagai acuan. Simpan `bukti/P1/` berisi ringkasan dua ukuran, order, iklan, keadaan Meta tertunda, penolakan akses dan hasil perintah.

**Angka kontrol**. Gunakan 15 Desember 2026 pukul 23.59 WIB sebagai contoh hari ke-15 yang sudah ditutup secara eksplisit. Dalam mode aktual, laju memakai hari selesai dan hari berjalan terpisah.

| Kasus | Harapan |
|---|---|
| 1–15 Desember | 523 order unik lunas, omzet Rp52.007.000, HPP Rp6.276.000, laba kotor Rp45.731.000 |
| Belanja dan laba | Rp12.729.000 dan Rp28.176.825. Fee Rp1.300.175 dan biaya operasional Rp3.525.000 |
| Atribusi | 438 paid teratribusi + 85 tanpa atribusi. ID numerik 0 valid. Iklan AD-006 menghabiskan Rp365.000 tanpa order sehingga CPA null |
| Target Rp80 juta lalu Rp60 juta | Rp1.749.563 lalu Rp499.563 per hari untuk 16 hari tersisa. Cek juga target terlampaui |
| Meta tertunda | Waktu Meta berubah ke 21.30, omzet aktif, nilai belanja lama tetap terlihat, label sementara, saran ditahan |

**Lulus lokal** bila alur tersebut benar-benar bisa dijalankan dan bukti sesuai. Hasil P1 belum membuktikan akses provider, login produksi atau lulus seluruh PRD.

### P2 · Persistensi, hak akses dan Scalev

**Baca** PRD utama 02–06 dan 18, ERD 1–3, 7, 9–10. Rancang urutan FK sebelum migrasi. Tambahkan tabel teknis autentikasi dan antrean yang dibutuhkan dengan dokumentasi. Gunakan data uji dua toko dan lima peran.

1. Siapkan migrasi stores, users, access_grants, saved_views, connections, event_inbox, sync_runs, audit_log, katalog, kontak, intents, orders, order_items, payments, refunds dan change_outbox mengikuti dependensi. Gunakan transaksi atomik, indeks unik dan pemeriksaan toko yang sama. Uji instalasi bersih dan pemulihan pada DB uji.
2. Tambahkan autentikasi, proteksi sesi dan MFA untuk aksi sensitif, otorisasi per toko, produk, peran dan PIC. Uji akses langsung URL, pencarian, totals, SSE, cache dan unduhan lintas toko. CS tidak bisa menandai lunas. Pengamat hanya menerima agregat.
3. Webhook → verifikasi sesuai kontrak sumber → tulis inbox unik → respons setelah tersimpan → worker memperbarui status dalam transaksi → revisi outbox → SSE minimal → panel terkait mengambil ulang data. Terapkan pemulihan event terlewat melalui API baca. Backfill tidak boleh mengirim pesan. Simulasikan payload sintetis di adaptor uji terisolasi, tanpa melemahkan verifikasi jalur live.
4. Simpan `paid_at` penuh pertama satu kali. Status settled dan pencairan memutakhirkan dana. Tangani retry, event terbalik dan status belum pasti. Pisahkan checkout tanpa order dan order menunggu. Jika event checkout tidak terbukti, tandai fitur tersebut belum tersedia.
5. Heartbeat 15 detik. Dua heartbeat terlewat memicu status tertunda dan fallback 30 detik. Saat pulih, kejar revisi per toko atau snapshot. Jangan memindahkan fokus, menyegarkan seluruh halaman atau menduplikasi baris.

**Bukti**. U01, U12, U15–U17, F13–F14. Minimal 95 dari 100 event valid muncul dalam 10 detik sejak diterima server. Catat hasil aktual dan pisahkan replay lokal dari bukti koneksi nyata.

### P3 · Keuangan, target dan produk

**Rute** FE03–FE06, FE12. Baca PRD 13–15, ERD 3–4, 6 dan 9.

- Migrasikan HPP berversi, bundel, pengeluaran, pencairan, alokasi, saldo, rencana dan eksperimen. Implementasikan API finance, targets, products, experiments dan ekspor. Hitung per order dan alokasikan ke item sebelum menggabungkan relasi satu-ke-banyak.
- Urutan laporan mengikuti omzet paid → kurangi refund sesuai tanggal → penjualan bersih → kurangi HPP → laba kotor → kurangi biaya variabel → kurangi belanja aktual → kurangi beban operasional. Bedakan kas, saldo, settled, pagu dan top-up. Laporkan biaya kosong sebagai penyebab laba sementara.
- Simpan revisi target, cakupan, pagu, bobot, dasar, pelaku dan alasan. Uji tanpa data, belum ada hari tutup, akhir bulan, target terlampaui, pembagian nol dan induk-anak. Gunakan pembulatan ke atas untuk kebutuhan harian.
- Bedakan siap jual, aktif dan eksperimen berjalan. Simpan hipotesis, SKU, materi, alokasi biaya, kapasitas, batas rugi, keputusan dan tinjauan. Sediakan cara melihat SKU yang belum terpetakan.

**Bukti**. U06, U09–U10, U14, F02–F04, F08, F16. Total refund dua item dan biaya teralokasi cocok dengan transaksi asal. Tes edit serentak menolak revisi lama.

### P4 · Meta baca saja bersama Hermes

**Rute** FE07, FE13, dampak ke FE02–FE06. Baca PRD 16, 18, 26, ERD 6, 8 dan 11 serta [brief Hermes](../BRIEF-HERMES-META-ADS.md).

- Claude menangani adaptor laporan, kontrak API internal, migrasi, penyimpanan dan UI. Hermes menyiapkan akses ads_read dan pembuktian akun bila diberi tugas pemasangan. Jangan mengirim token, mengubah iklan atau mengklaim validasi dari fixture.
- Paginasi per akun dan hari, staging hingga lengkap, upsert menurut kunci ERD. Bedakan zona waktu akun dari WIB. Jangkauan dan frekuensi sesuai level dan rentang. Biaya harian hanya satu fakta per iklan. Saat halaman kedua gagal tetap gunakan snapshot lengkap terakhir.
- Usulan awal sinkron 30 menit, terlambat 60 menit, cek ulang tujuh hari setiap malam. Access error atau hasil parsial segera menahan saran terkait. Pisahkan status harian dan rentang. Uji API pulih setelah CSV tanpa menambah biaya dua kali.
- Satu atribusi utama per order berdasarkan bukti ID dan klik. Pisahkan bantuan WhatsApp dan yang tidak terpetakan. Kredit iklan tidak boleh menambah omzet. Jangan menyambungkan berdasarkan nama atau pixel ID.

**Bukti**. F05–F07, U08, U23–U27. Tandai H01–H10 sesuai bukti Hermes. Rekonsiliasi tujuh hari tutup dengan Ads Manager wajib untuk laporan lengkap.

### P5 · CRM dan pipeline

**Rute** FE08–FE10. Baca PRD 07–10 dan 12, ERD 2, 5, 7, 9–10 serta brief desain bagian 6.

- Implementasikan profil kontak, histori persetujuan, kepemilikan bundel, tahap peluang, tag, tugas dan pemantauan. Satu kontak dapat memiliki beberapa peluang. Pisahkan order asal dari hasil penawaran.
- Implementasikan daftar pipeline, kanvas kosong dan empat templat. Ubah bentuk contoh nodes menjadi steps dengan step_key stabil, edges berport dan konfigurasi bertipe. Simpan dan validasi di server. Jangan mengevaluasi teks sebagai kode. Cabang tidak pasti harus ditangani eksplisit.
- Gunakan satu evaluator aturan untuk simulasi dan eksekusi, dengan jam virtual dan efek terisolasi saat simulasi. Simpan posisi dan revisi secara aman. Versi aktif terkunci. Run mengunci versi dan token peserta dikunci saat transisi. Terapkan kunci unik pemicu lintas versi.
- Jalankan skenario lunas sebelum timer, status tidak pasti, STOP saat jeda, kepemilikan produk lewat bundel dan dua penyunting bersamaan. Pantau harus bisa menjelaskan alasan peserta berhenti atau masih menunggu.

**Bukti**. U02, U07, U18–U21, F09–F11. Ubah 60 menjadi 90 menit. Peserta lama tetap 60, peserta baru 90. Tidak ada pesan keluar saat simulasi.

### P6 · WooWa dan broadcast

**Rute** FE11, FE13 dan tugas. Baca PRD 09–12 dan ERD 5, 9–10. Mulai dengan transport tiruan yang merekam hasil uji saja.

- Draf → segmen → deduplikasi nomor → daftar pengecualian → pratinjau → persetujuan pemilik → penjadwalan → evaluasi ulang per penerima. Hilangkan yang tanpa izin, diblokir, sudah memiliki target, lewat batas frekuensi atau tidak relevan. Cegah persetujuan draf sendiri oleh CS.
- Satu pengendali per tujuan. Periksa izin, STOP, status order, validitas tautan, versi, batas waktu, jam dan kuota menjelang pengiriman. Jika pembayaran tidak terverifikasi, tahan. Jika timeout setelah permintaan, tandai unknown dan periksa status sebelum upaya berikutnya. Catat callback satu kali. Status sampai membutuhkan bukti.
- Sediakan jeda, pembatalan, henti darurat dan prosedur pemulihan. Pengujian internal nyata menunggu mandat, nomor uji, validasi sesi, bukti izin dan persetujuan eksplisit.

**Bukti**. U03–U05, U21–U22, F10, F12. Tes klik ganda menghasilkan satu pekerjaan. STOP menghentikan antrean terkait di semua kampanye.

### P7 · Rekomendasi, pengujian akhir dan kesiapan rilis

**Baca** PRD 16–21 dan 26–27. Kembangkan pekerjaan lokal meski bukti eksternal masih tertunda.

1. Terapkan prioritas aturan kualitas data, batas rugi, turunkan, fatigue, naikkan dan pertahankan menurut PRD 17. Pagu habis selalu memperingatkan. Gunakan dua kelompok klik matang yang sebanding, sampel cukup dan batas CPA produk. Ambang di PRD adalah parameter uji. Tampilkan alasan, versi aturan, pembanding, PIC dan waktu tinjau. Keputusan hanya dicatat internal.
2. Uji U11 dan seluruh matriks yang relevan. Uji ringkasan 100.000 order simulasi dan 10 pengguna bersamaan pada DB uji. Sasaran p95 maksimum 3 detik untuk permintaan API. Catat latensi browser secara terpisah.
3. Siapkan dokumentasi staging, konfigurasi TLS dan SSE tanpa buffering, backup terenkripsi, pemantauan worker, pemulihan dan rollback. Lakukan latihan lokal. Setelah restore, verifikasi pembayaran, opt-out dan pesan terkirim sebelum membuka kembali pengiriman.
4. Laporkan tiap sumber sebagai simulasi, belum diuji, lolos uji eksternal atau bermasalah sesuai bukti. Status lokal selesai tidak mengizinkan deployment. Pisahkan checklist aktivasi yang perlu dikerjakan pemilik dan Hermes.

## C. Penutupan setiap sesi

Jalankan perintah yang benar-benar ada. Catat status untuk setiap hasil, termasuk tes belum berjalan. Setelah npm scripts tersedia, urutan dasar dari folder `app/` adalah sebagai berikut.

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e
```

Gunakan server lokal terisolasi dan fixture deterministik. Catat bila build atau pengujian memerlukan layanan yang belum ada. Jangan menandai kasus lulus hanya dari inspeksi kode. Simpan perubahan file, perintah, log bersih, tangkapan layar, perbedaan desain, penghambat dan tugas berikutnya dalam [status](STATUS.md). Beri pemilik cara mencoba alur yang sudah terbukti.

