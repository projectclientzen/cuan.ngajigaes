# Laporan kesiapan NgajiGaes (P7, 18 Des 2026)

**Status selesai lokal tidak mengizinkan deployment.** P0–P7 selesai di pengembangan lokal dengan data sintetis dan transport tiruan. Tidak ada konektor asli, akun asli, VPS, domain, DNS atau pesan nyata yang dipakai atau dibuat. Aplikasi belum boleh dipasang di produksi, dihubungkan ke akun asli atau dipakai mengirim pesan. Izin rilis adalah keputusan pemilik per sumber, setelah bukti eksternal di bawah ada. Matriks uji lengkap: [UJI.md](UJI.md). Operasi: [OPERASI.md](OPERASI.md). Uji beban: [bukti-perf](bukti-perf/README.md).

## 1. Status per sumber

Skala: **simulasi** (hanya adaptor sintetis/tiruan, tidak ada kontak ke sumber), **belum diuji** (belum ada uji sama sekali terhadap sumber nyata), **lolos uji eksternal** (bukti dari sumber nyata ada), **bermasalah** (uji eksternal dijalankan dan gagal). Tidak ada sumber yang berstatus lolos uji eksternal atau bermasalah karena tidak satu pun diuji secara eksternal.

| Sumber | Status | Yang ada (lokal) | Yang belum ada (eksternal) |
|---|---|---|---|
| **Scalev** | **simulasi** | Webhook berverifikasi tanda tangan (adaptor uji), inbox unik, pembaruan status dalam transaksi, urutan event terbalik, paid lalu settled, rekonsiliasi dengan sumber baca tiruan, SSE (U01, U15–U17). `paid_at` tertulis satu kali. Replay 100 event lokal: 100/100 dalam 10 detik, p95 ≈ 24 ms (bukan angka koneksi nyata). | Toko nyata, jenis event dan urutan sebenarnya, validasi tanda tangan webhook nyata, status dan waktu pembayaran, event checkout/intent (fitur ditandai belum tersedia bila tidak terbukti), rekonsiliasi dengan API baca nyata, tampilan 10 detik dari Scalev nyata. |
| **Meta Ads Insights** | **simulasi** (H01–H08 dan H10 **belum diuji**; H09 hitungan lulus lokal) | Sinkron harian dan periode dengan sumber sintetis, staging lalu terbit atomik, hasil parsial tidak menggantikan snapshot lengkap, akses ditolak menahan saran, impor CSV dua langkah dengan persetujuan MFA, atribusi satu kredit utama, mesin saran PRD 17 (P7). Klien HTTP terkunci: `CONNECTORS_ENABLED` dan `META_SYNC_ENABLED` mati, nol panggilan ke `graph.facebook.com`. | Seluruh H01–H10 di [PROMPT-HERMES.md](PROMPT-HERMES.md): token baca dan identitas akun, kontrak respons nyata (nama field, paginasi), rekonsiliasi tujuh hari dengan Ads Manager (wajib untuk laporan lengkap, PRD 19), bukti klik/UTM dari Scalev nyata, rotasi token. Alur input dan layar rekonsiliasi belum dibuat. |
| **WooWa Eco** | **simulasi** (adaptor nyata sengaja terkunci, tanpa kode jaringan) | Pengendali pengiriman, normalisasi nomor, STOP lintas kampanye dan alur, timeout menjadi `unknown` tanpa kirim ulang buta, callback idempoten, bukti wajib untuk sampai, henti darurat, pemulihan tiga konfirmasi (U03–U05, U22, F10, F12). Semua pesan hanya direkam. | Kontrak API (kirim, status, webhook, tanda tangan), sesi WooWa, batas kirim, balasan STOP nyata, nomor uji berizin, mandat pengiriman internal, bukti izin penerima, webhook publik, kirim ulang, metrik pemulihan 72 jam dan penawaran 7 hari. Batas kirim dan template memakai parameter uji (`DEFAULT_LIMITS`). |
| **VPS, domain, TLS, backup luar VPS** | **belum diuji** | Skrip backup/restore dan pemantauan, latihan lokal lulus ([OPERASI.md](OPERASI.md)). | Seluruh pemasangan: staging terpisah, TLS, proksi (SSE tanpa buffering diuji di proksi nyata), penyimpanan backup di luar VPS, latihan restore dari sana, uji kapasitas VPS. |
| **Produksi** | **belum diaktifkan** | – | Tinjauan pemilik sesuai lingkup rilis. |

## 2. Hasil uji lokal (ringkas)

Ringkasan jumlah per status ada di [UJI.md](UJI.md): 53 ID, 40 lulus lokal (simulasi) termasuk U11 dan F05, 2 belum diuji (U07, F16) dan 11 menunggu bukti eksternal (H01–H08, H10, U24, U25). Rincian angka perintah terakhir ada di [STATUS.md](STATUS.md) dan [catatan Agen I](catatan/agen-I-p7-rilis.md).

Uji beban lokal (100.000 order, 10 pengguna bersamaan, satu mesin 4 vCPU): p95 ringkasan 1.959 ms, sasaran ≤ 3.000 ms lulus lokal. Ini bukan janji kapasitas VPS (PRD 18). Latensi browser dicatat terpisah (p95 4.714 ms untuk 10 pengguna dengan Chromium di mesin yang sama).

## 3. Masalah terbuka yang diketahui

Dari catatan agen B–I dan uji P7. Tidak ada yang berstatus gagal pada matriks, tetapi hal-hal ini membatasi klaim:

1. **Saran memakai tanggal order sebagai pengganti tanggal klik.** PRD 16 meminta kelompok tanggal klik; data klik/UTM nyata belum diverifikasi (H07). Mesin saran memakai tanggal order dan menandainya di komparator. Hasil harus dikalibrasi ulang setelah ada data klik nyata.
2. **Ambang saran adalah parameter uji.** `saran-v1` (live) mengikuti usulan PRD 17 (7 hari, tunggu 7 hari); `saran-v1-simulasi` (demo dan test) memakai rentang 15 hari agar selaras dengan fixture reach/frekuensi. Keduanya belum dikalibrasi dengan histori bisnis; pemilik menetapkan nilai.
3. **Penjualan bersih untuk batas CPA** memakai omzet lunas per order produk, belum dikurangi refund per produk; biaya variabel memakai laju fee simulasi (bukan `expenses`). Margin per produk dari saran dapat meleset sampai fee dan refund per produk tersambung.
4. **Alarm aktif ke pemilik belum ada** (PRD 18); hanya CLI `npm run ops:check` dan banner sumber di UI.
5. **Rekonsiliasi Meta 7 hari belum punya UI** (H02, U25). Tabel ada.
6. **U07 sebagian**: tautan order hasil penawaran ke order tujuan terverifikasi belum ada. **F16 sebagian**: grafik belum membedakan sementara/parsial.
7. **Kinerja**: satu proses Node melayani semua permintaan; ringkasan ± 0,43 dtk per permintaan tunggal pada 100.000 order. Naik ke skala lebih besar butuh lebih dari satu proses atau agregat harian terhitung. Cache daftar order divalidasi sidik jari data di setiap permintaan; belum diuji dengan banyak toko besar sekaligus.
8. **Satu uji integrasi pernah gagal sekali** (`woowa.test.ts` U04) pada run pertama setelah beban berat di mesin yang sama, lalu lulus dalam tiga run berikutnya dan sendiri. Diduga sensitif waktu; belum diselidiki.
9. **Retensi data pribadi** belum ditetapkan; pembersih event live belum didaftarkan ke worker. Permintaan koreksi/penghapusan belum punya alur.
10. **Mobile**: kolom status saran di tabel iklan disembunyikan di bawah 768 px mengikuti desain tabel P1 (PRD meminta status tampil di ponsel); status tampil di halaman detail.
11. Peringatan lint tersisa hanya pada berkas konfigurasi Playwright lokal yang tidak di-commit.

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

- [ ] **H01 Akses**: bisnis, aplikasi, akun iklan dan pengguna teknis terkait; token disimpan sebagai `secret_ref` di server; identitas, zona dan mata uang akun tercatat; akun di luar cakupan ditolak; daftar request membuktikan tidak ada operasi ubah.
- [ ] **Kontrak respons**: satu hari tutup tingkat iklan dengan field persis `DAILY_FIELDS`; bandingkan dengan `http-client.ts` dan `source.ts`; simpan fixture tersamarkan; perbaiki kode seminimal mungkin dengan tes.
- [ ] **Sinkron uji** di database terpisah: satu hari, tujuh hari tutup, lalu histori 30 hari; ulangi sinkron, total tidak berubah (H04).
- [ ] **H02 Rekonsiliasi tujuh hari** dengan Ads Manager (akun, zona, mata uang, tingkat, filter sama): spend cocok sampai presisi sumber, impresi dan klik cocok setelah stabil; isi `ad_reconciliations`; selisih yang belum selesai berarti gagal.
- [ ] **H03, H05, H06**: iklan tanpa order dan dihentikan tetap berbiaya; halaman kedua gagal, token dicabut (hanya dengan persetujuan), kuota habis; reach/frequency per periode dan tingkat.
- [ ] **H07 Jejak order**: contoh order nyata dengan ID iklan, tanpa ID, ambigu dan dibantu WA; rekomendasi UTM.
- [ ] **H08 Impor darurat CSV** lalu API pulih tanpa penjumlahan, dengan persetujuan pemilik.
- [ ] **H10 Keamanan dan pemulihan**: token tidak muncul di browser, Git, log atau ekspor; rotasi dan pemulihan teruji tanpa merusak data Scalev.
- [ ] Tabel H01–H10 diisi Lulus/Gagal/Belum diuji dengan bukti tersamarkan di [UJI.md](UJI.md), dan status akhir SIAP DIAKTIFKAN atau TERTAHAN dengan alasan.
- [ ] Hasil rekonsiliasi dipakai pemilik untuk memutuskan kapan `META_SYNC_ENABLED` dinyalakan; setelah aktif, sinkron 30 menit, terlambat 60 menit, cek ulang tujuh hari tiap malam.

## 6. Pernyataan batas

- Hasil "Lulus lokal (simulasi)" membuktikan perilaku kode pada data sintetis. Tidak membuktikan bahwa sumber nyata mengirim data yang kode ini harapkan.
- Aplikasi tidak mengubah budget, iklan atau pesan di platform mana pun. Saran iklan hanya dicatat internal; perubahan dikerjakan manual di Ads Manager.
- Tidak ada rahasia, token atau data pelanggan nyata dalam repositori, bukti atau laporan ini.
