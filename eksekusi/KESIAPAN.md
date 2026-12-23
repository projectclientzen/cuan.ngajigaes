# Laporan kesiapan NgajiGaes (P7, 18 Des 2026; bagian 1, 2, 5, 6 diperbarui 22 Des 2026)

**Status selesai lokal tidak mengizinkan deployment.** P0–P7 selesai di pengembangan lokal. Sesudahnya (19–20 Des 2026) Hermes membaca Meta dan Scalev asli (baca saja) dan memasang staging sebagian di VPS dengan data uji. Tidak ada pesan nyata, perubahan iklan atau pemasangan produksi. Aplikasi belum boleh dipasang di produksi atau dipakai mengirim pesan. Izin rilis adalah keputusan pemilik per sumber, setelah bukti eksternal di bawah ada. Matriks uji lengkap: [UJI.md](UJI.md). Operasi: [OPERASI.md](OPERASI.md). Uji beban: [bukti-perf](bukti-perf/README.md).

## 1. Status per sumber

Skala: **simulasi** (hanya adaptor sintetis/tiruan, tidak ada kontak ke sumber), **belum diuji** (belum ada uji sama sekali terhadap sumber nyata), **lolos sebagian** (sebagian bukti dari sumber nyata ada, sisanya disebut), **lolos uji eksternal** (bukti lengkap), **bermasalah** (uji eksternal dijalankan dan gagal).

| Sumber | Status | Yang ada (lokal) | Yang belum ada (eksternal) |
|---|---|---|---|
| **Scalev** | **lolos sebagian** (API baca tervalidasi, webhook belum) | Adaptor baca diluruskan ke kontrak nyata; 4.326 order nyata terbaca dan direkonsiliasi, jalankan ulang tanpa data baru ([catatan](catatan/hermes-scalev-nyata.md)). Webhook `/api/webhooks/orderscalev` diuji lokal (U01, U15–U17). | Webhook dan tanda tangan nyata (belum dipasang), event refund nyata, urutan event, UTM/checkout intent (tidak ada di respons API order), latensi dan tampilan 10 detik dari Scalev nyata, API key baca saja. |
| **Meta Ads Insights** | **lolos sebagian** (H01, H03, H04, H06 lulus data nyata; H02 bersyarat) | Sinkron nyata baca saja, rekonsiliasi ekspor Ads Manager 13–19 Des: 6/7 hari identik, 19 Des selisih Rp4 + 1 impresi ([catatan](catatan/hermes-meta-validasi-3.md)). H05, H08, H09 lulus simulasi. | Ulang H02 untuk 19 Des setelah data stabil, token baca saja (H01), H07 jejak order (menunggu webhook Scalev), rotasi token asli (H10 sebagian), H08/H09 dengan data nyata. `META_SYNC_ENABLED` belum dinyalakan. |
| **WooWa Eco** | **simulasi** (adaptor nyata sengaja terkunci, tanpa kode jaringan) | Pengendali pengiriman, normalisasi nomor, STOP lintas kampanye dan alur, timeout menjadi `unknown` tanpa kirim ulang buta, callback idempoten, bukti wajib untuk sampai, henti darurat, pemulihan tiga konfirmasi (U03–U05, U22, F10, F12). Semua pesan hanya direkam. | Kontrak API (kirim, status, webhook, tanda tangan), sesi WooWa, batas kirim, balasan STOP nyata, nomor uji berizin, mandat pengiriman internal, bukti izin penerima, webhook publik, kirim ulang, metrik pemulihan 72 jam dan penawaran 7 hari. Batas kirim dan template memakai parameter uji (`DEFAULT_LIMITS`). |
| **VPS, domain, TLS, backup luar VPS** | **lolos sebagian** (staging sebagian; uji beban di VPS gagal) | Stack mode test jalan di VPS pemilik, backup lokal dan restore 7 detik lulus ([laporan](bukti-ops/fase1-vps/LAPORAN-STAGING.md)). | Subdomain, TLS asli, proksi (SSE, X-Forwarded-For), backup di luar VPS. Uji beban 100.000 order di VPS bersama: p95 4.618 ms, di atas sasaran 3.000 ms; ulang di jam sepi. |
| **Produksi** | **belum diaktifkan** | – | Tinjauan pemilik sesuai lingkup rilis. |

## 2. Hasil uji lokal (ringkas)

Dihitung dari baris [UJI.md](UJI.md) (tabel ringkasan di bagian bawah berkas itu masih angka 18 Des): 53 ID = 41 lulus lokal (simulasi), 3 lulus (simulasi: H05, H08, H09), 4 lulus data nyata (H01, H03, H04, H06), 1 lulus bersyarat (H02), 1 sebagian (H10), 3 menunggu bukti eksternal (H07, U24, U25). Rincian angka perintah ada di [STATUS.md](STATUS.md) dan catatan agen.

Uji beban lokal (100.000 order, 10 pengguna bersamaan, satu mesin 4 vCPU): p95 ringkasan 1.959 ms, sasaran ≤ 3.000 ms lulus lokal. Ini bukan janji kapasitas VPS (PRD 18). Latensi browser dicatat terpisah (p95 4.714 ms untuk 10 pengguna dengan Chromium di mesin yang sama).

## 3. Masalah terbuka yang diketahui

Dari catatan agen B–I dan uji P7. Tidak ada yang berstatus gagal pada matriks, tetapi hal-hal ini membatasi klaim:

1. **Saran memakai tanggal order sebagai pengganti tanggal klik.** PRD 16 meminta kelompok tanggal klik; data klik/UTM nyata belum diverifikasi (H07). Mesin saran memakai tanggal order dan menandainya di komparator. Hasil harus dikalibrasi ulang setelah ada data klik nyata.
2. **Ambang saran adalah parameter uji.** `saran-v1` (live) mengikuti usulan PRD 17 (7 hari, tunggu 7 hari); `saran-v1-simulasi` (demo dan test) memakai rentang 15 hari agar selaras dengan fixture reach/frekuensi. Keduanya belum dikalibrasi dengan histori bisnis; pemilik menetapkan nilai.
3. **Penjualan bersih untuk batas CPA** · **ditutup lokal (Fase A, merge 0fd17ae, Agen J A4).** Penjualan bersih = omzet lunas dikurangi refund terkonfirmasi, HPP dikurangi `cost_reversed`, biaya variabel nyata dari pembukuan (langsung per order, selebihnya proporsional omzet kotor). Produk beromzet tanpa baris biaya ditahan `FEE_MISSING`, tidak ditebak nol. Angka kontrol keuangan tidak berubah (52.007.000 / 28.176.825). Sisa: nilai saran pada data demo dan seed memang sama karena tidak ada refund dan tarif fixture; efeknya terbukti hanya di `produk-ekonomi-pg.test.ts`, belum di data bisnis nyata.
4. **Alarm aktif ke pemilik** · **ditutup lokal untuk mesin alarm, belum untuk pengiriman nyata (Fase A, merge 00aa36c, Agen K A2).** Ada perencana alarm (fire, repeat, resolve, suppressed), worker 5 menit, riwayat `alert_events`, panel Pengaturan, API dan `npm run ops:alerts`. Email dan Telegram hanya adaptor terkunci tanpa kode jaringan, belum teruji ke penyedia, dan terbuka hanya di `APP_MODE=live` dengan `ALERTS_ENABLED=true` dan `CONNECTORS_ENABLED=true`. Kanal dan ambang (keputusan B5) masih usulan menunggu pemilik; sampai kanal dipilih dan diuji, worker mati tetap hanya tampak di riwayat dan banner UI.
5. **Rekonsiliasi Meta 7 hari** · **UI ditutup lokal (Fase A, merge 0fd17ae, Agen J A1).** Ada input total per akun atau CSV Ads Manager per iklan per hari, selisih per baris, status `matched` hanya bila nol selisih, empat mata (pembuat tidak boleh meninjau) dan MFA segar, serta label "laporan lengkap" di `/iklan`. Per 22 Des 2026 H02 dan U25 lulus bersyarat dengan data nyata (Hermes, akun iklan kedua, 13–19 Des): 6/7 hari identik dengan ekspor Ads Manager, 19 Des selisih Rp4 dan diulang setelah data stabil.
6. **U07 dan F16** · **ditutup lokal (Fase A, merge 0fd17ae, Agen J A5).** U07: tautan order hasil penawaran terverifikasi (tepat satu kandidat = tertaut dan menang dengan nilai aktual baris produk tujuan; dua kandidat atau order sudah dipakai = `ambiguous` tanpa atribusi; tanpa bukti ditawari = tanpa atribusi). F16: grafik membedakan final, sementara dan parsial (pola garis, penanda, pita latar, legenda, kolom Status, teks pembaca layar). Sisa: U07 hanya menautkan order lunas, penawaran kedaluwarsa tidak ditutup otomatis, tidak ada tinjau manual untuk kasus ambigu, refund sesudah tautan tidak membatalkannya; status parsial Meta di Ringkasan diturunkan dari status sumber dan waktu sinkron terakhir, bukan daftar hari kosong.
7. **Kinerja**: satu proses Node melayani semua permintaan; ringkasan ± 0,43 dtk per permintaan tunggal pada 100.000 order. Naik ke skala lebih besar butuh lebih dari satu proses atau agregat harian terhitung. Cache daftar order divalidasi sidik jari data di setiap permintaan; belum diuji dengan banyak toko besar sekaligus.
8. **Satu uji integrasi pernah gagal sekali** (`woowa.test.ts` U04) · **ditutup (Fase A, merge 00aa36c, Agen K A6).** Akar masalah ada di tes, bukan pengendali: tes memilih korban STOP dari kontak ber-`contact_id` terkecil, padahal dua kampanye mengantre ke kontak itu dan pengendali mengurutkan dengan `id` UUID acak, sehingga pada sebagian run kampanye A sudah mengirim sebelum STOP. Perbaikan: korban dipilih dari pesan antre yang nomornya belum pernah dikirimi dan asersi memeriksa kunci tujuan yang direkam transport. Tanpa menaikkan timeout atau melewati tes. Catatan Agen K melaporkan 20 kali `woowa.test.ts` dan 3 kali suite integrasi penuh stabil.
9. **Retensi data pribadi dan koreksi/hapus** · **ditutup lokal (Fase A, merge 00aa36c, Agen K A3; pelindung diperkuat di migrasi 0960, Agen M).** Pembersih idempoten dengan dry-run terdaftar di worker (`live-retention` dan job harian), alur koreksi/hapus per pelanggan (izin `privacy.manage`, pemilik, MFA segar), panel Pengaturan dan detail kontak. Pelindung append-only kini berbasis peran database (`ng_purge_owner`, `ng_purge_runner`, fungsi SECURITY DEFINER), bukan bendera sesi; `consent_log` dan `message_blocks` tidak bisa dihapus. Sisa: masa simpan adalah usulan menunggu keputusan pemilik (B4) dan belum ditinjau secara hukum (UU PDP); backup lama tetap memuat data sebelum dihapus; hapus hanya per toko per permintaan; role pekerja produksi harus diberi `GRANT ng_purge_runner` (OPERASI 11).
10. **Mobile** · **ditutup lokal (Agen M).** Status saran (Naikkan, Fatigue, Pertahankan, Batas rugi, dan sebagainya) kini tampil di ponsel (≤ 767 px): sel status turun ke baris kedua di bawah nama iklan (`stackBelow` pada `DataTable`), sehingga tabel tetap tiga kolom sesuai BRIEF-DESIGN (nama, belanja, ROAS) dan acuan `iklan-390.png`, tanpa kolom baru dan tanpa scroll horizontal. Di ≥ 768 px status tetap kolom sendiri. Diuji di `tests/e2e/p7-saran.spec.ts` (320, 390, 767: status terlihat, sejajar kiri dengan nama, di dalam baris, header Status tersembunyi; 768 dan 1280: kolom sendiri di kanan nama). Sisa: tidak ada tinjauan manusia di 320 px; tangkapan `bukti/P7` lama belum dibuat ulang.
11. **Gerbang keamanan sebelum konektor nyata** · ditinjau (Agen AN, `agen/keamanan-live`; KEAMANAN bagian 3l). Putusan untuk Scalev dan Meta: **LAYAK DENGAN SYARAT**. WooWa: **tidak ditinjau untuk dinyalakan, tetap mati**. Tidak ada temuan Critical atau High; R-53..R-57 diperbaiki, R-58..R-62 terbuka atau diterima. Syarat: (1) `deploy/README-produksi.md` bagian 9 butir 1 sampai 18 lulus di server sebelum menyalakan, butir 19 sampai 23 sesudahnya; (2) konfigurasi nginx dengan batas laju masuk terpasang dan `nginx -t` lulus; (3) hanya satu koneksi Scalev aktif (R-58); (4) satu event Scalev nyata membuktikan skema tanda tangan, bila gagal matikan koneksi; (5) kunci Scalev tipe Restricted dan token Meta `ads_read`. Belum dilakukan: uji di server, uji terhadap Scalev atau Meta nyata, uji penetrasi eksternal. Ulangi tinjauan bila WooWa akan dinyalakan atau toko kedua ditambahkan.
12. **After-sales dan Peta Produk** · ditutup lokal (Agen T, merge 956487d). Semua kiriman masih transport perekam; aturan jam kirim untuk pengingat webinar malam menunggu keputusan pemilik (B7).
13. Peringatan lint tersisa hanya pada berkas konfigurasi Playwright lokal yang tidak di-commit.

## 4. Checklist aktivasi untuk pemilik

Centang hanya yang sudah terbukti. Urutan: laporan lebih dulu, kanal pesan terakhir (PRD 19).

**Keputusan dan akses**
- [ ] Menetapkan target omzet, pagu iklan dan dana tes per bulan, serta pengguna dan perannya (PRD 27).
- [ ] Menetapkan kontribusi per order yang diinginkan dan menyetujui ambang saran iklan (versi aturan `saran-v1`), atau menyuruh kalibrasi dari histori.
- [ ] Mengonfirmasi SKU aktif, bundel, HPP per produk (nol harus dikonfirmasi), sumber refund dan pencairan.
- [ ] Menetapkan masa simpan data per jenis dan prosedur permintaan koreksi/penghapusan.
- [ ] Menunjuk pelaksana latihan restore bulanan dan penerima alarm.

**Infrastruktur**
- [ ] Menyediakan VPS dan domain; subdomain staging terpisah dari produksi.
- [ ] Menghasilkan kunci age untuk backup, menyimpan kunci pribadi di luar VPS (dua tempat), dan menyediakan penyimpanan backup di luar VPS.
- [ ] Menyetujui pasang TLS dan proksi sesuai [OPERASI.md](OPERASI.md); memeriksa SSE di staging.
- [ ] Memantau hasil latihan restore pertama dari penyimpanan di luar VPS (target 4 jam, kehilangan ≤ 24 jam).
- [ ] Menghubungkan keluaran `ops:check` ke kanal yang dibaca pemilik.

**Sumber**
- [ ] Scalev: memberi akses toko uji, izin baca API, rahasia webhook, dan mengonfirmasi event serta paket yang dipakai (PRD 27). Menyetujui aktivasi Scalev nyata hanya setelah rekonsiliasi dan latensi terbukti.
- [ ] Meta: memberi Hermes akses `ads_read` untuk akun yang disetujui; menyetujui impor CSV darurat bila perlu; menyetujui aktivasi hanya setelah H01–H10 dan rekonsiliasi tujuh hari lulus.
- [ ] WooWa: memberi mandat pengujian internal, nomor uji milik pemilik, batas kirim dan bukti izin penerima; setiap pengiriman produksi butuh persetujuan eksplisit dan MFA. Tidak ada pesan nyata sebelum itu.

**Rilis**
- [ ] Menandatangani lingkup rilis tahap 1 (laporan) dan hanya setelah itu tahap berikutnya. Menyetujui `CONNECTORS_ENABLED=true` per sumber, satu per satu.

## 5. Checklist aktivasi untuk Hermes (Meta Ads Insights, baca saja)

Rujukan: [BRIEF-HERMES-META-ADS.md](../BRIEF-HERMES-META-ADS.md) dan [PROMPT-HERMES.md](PROMPT-HERMES.md). Hermes tidak mengubah iklan, anggaran atau data Scalev, dan tidak mengirim token melalui dokumen.

- [x] **H01 Akses** (lulus data nyata; sisa: token baca saja dari pemilik): bisnis, aplikasi, akun iklan dan pengguna teknis terkait; token disimpan sebagai `secret_ref` di server; identitas, zona dan mata uang akun tercatat; akun di luar cakupan ditolak; daftar request membuktikan tidak ada operasi ubah.
- [x] **Kontrak respons**: satu hari tutup tingkat iklan dengan field persis `DAILY_FIELDS`; bandingkan dengan `http-client.ts` dan `source.ts`; simpan fixture tersamarkan; perbaiki kode seminimal mungkin dengan tes.
- [x] **Sinkron uji** di database terpisah: satu hari, tujuh hari tutup, lalu histori 30 hari; ulangi sinkron, total tidak berubah (H04).
- [ ] **H02 Rekonsiliasi tujuh hari** (lulus bersyarat; ulang 19 Des setelah stabil) dengan Ads Manager (akun, zona, mata uang, tingkat, filter sama): spend cocok sampai presisi sumber, impresi dan klik cocok setelah stabil; isi `ad_reconciliations`; selisih yang belum selesai berarti gagal.
- [x] **H03, H05, H06** (H05 baru simulasi): iklan tanpa order dan dihentikan tetap berbiaya; halaman kedua gagal, token dicabut (hanya dengan persetujuan), kuota habis; reach/frequency per periode dan tingkat.
- [ ] **H07 Jejak order** (menunggu webhook Scalev): contoh order nyata dengan ID iklan, tanpa ID, ambigu dan dibantu WA; rekomendasi UTM.
- [ ] **H08 Impor darurat CSV** (lulus simulasi; CSV nyata belum) lalu API pulih tanpa penjumlahan, dengan persetujuan pemilik.
- [ ] **H10 Keamanan dan pemulihan** (sebagian; rotasi token asli menunggu pemilik): token tidak muncul di browser, Git, log atau ekspor; rotasi dan pemulihan teruji tanpa merusak data Scalev.
- [x] Tabel H01–H10 diisi di [UJI.md](UJI.md) dengan bukti tersamarkan; status akhir Hermes: SIAP DIAKTIFKAN dengan catatan (H01 token, H07, H10).
- [ ] Hasil rekonsiliasi dipakai pemilik untuk memutuskan kapan `META_SYNC_ENABLED` dinyalakan; setelah aktif, sinkron 30 menit, terlambat 60 menit, cek ulang tujuh hari tiap malam.

## 6. Pernyataan batas

- Hasil "Lulus lokal (simulasi)" membuktikan perilaku kode pada data sintetis. Tidak membuktikan bahwa sumber nyata mengirim data yang kode ini harapkan. Bukti sumber nyata terbatas pada yang disebut di bagian 1.
- Aplikasi tidak mengubah budget, iklan atau pesan di platform mana pun. Saran iklan hanya dicatat internal; perubahan dikerjakan manual di Ads Manager.
- Tidak ada rahasia atau token dalam repositori, bukti atau laporan ini. Sampel Scalev `nyata-tersamarkan` memakai ID sintetis tanpa telepon, email dan alamat; angka uang, status dan waktu asli. Riwayat Git sebelum 22 Des 2026 masih memuat ID order, ID pelanggan dan kursor asli.
