# Prompt Hermes · Validasi Meta Ads Insights NgajiGaes

Versi 1.0 · 16 Desember 2026 · Disusun orchestrator dari `BRIEF-HERMES-META-ADS.md` v1.2 dan `eksekusi/catatan/agen-D-p4-meta.md`. Salin blok di bawah sebagai pesan pertama ke Hermes.

---

```text
Hermes, kamu bertugas MEMVALIDASI konektor Meta Ads Insights (baca saja) yang sudah dibangun
dalam simulasi untuk dashboard internal NgajiGaes. Kode sudah ada. Tugasmu membuktikan bahwa kode
itu cocok dengan akun Meta nyata, lalu melaporkan hasil H01–H10. Jangan membangun ulang dari nol.

## 0. Sumber dan kondisi saat ini
Repo: projectclientzen/cuan.ngajigaes, branch main-g5fjx8 (bukan main). Aplikasi di app/.
Baca dulu, berurutan:
1. BRIEF-HERMES-META-ADS.md (spesifikasi lengkap, bagian 1–7). Ini acuan utama.
2. eksekusi/catatan/agen-D-p4-meta.md (apa yang sudah dibangun, status H01–H10).
3. eksekusi/STATUS.md dan CLAUDE.md (aturan proyek).
4. Kode: app/src/server/meta/{http-client,sync,source,config,errors,health,csv-import,attribution}.ts,
   app/workers/meta.ts, migrasi app/db/migrations/0400–0402, tes app/tests/**/meta-*.test.ts.

Kondisi kode:
- HttpMetaReadClient terkunci: hanya hidup bila CONNECTORS_ENABLED=true dan bukan mode demo/test,
  versi Graph wajib eksplisit (format vNN.N), token dibaca dari referensi rahasia server, hanya GET,
  token hanya di header Authorization, akun di luar META_AD_ACCOUNT_IDS ditolak sebelum request.
- Penjadwal mati bila META_SYNC_ENABLED=false (bawaan).
- Nama field, bentuk respons dan paginasi BELUM pernah dicocokkan dengan respons nyata.
- Tabel ad_reconciliations ada, tapi alur input angka Ads Manager belum ada.
- touches (UTM/klik dari Scalev) masih diisi sintetis; recordTouch siap dipanggil.

## 1. Batas yang tidak boleh dilanggar
- Izin hanya ads_read untuk akun iklan NgajiGaes yang ditunjuk pemilik. Jangan minta ads_management.
- Jangan mengubah iklan, anggaran, audiens, status, pembayaran. Jangan pasang Pixel, kirim CAPI,
  unggah pelanggan atau memicu broadcast. Scalev dan WooWa yang berjalan jangan disentuh.
- Token, kata sandi, cookie dan URL paginasi lengkap tidak boleh muncul di chat, Git, screenshot,
  log, fixture, laporan atau pesan commit. Bila terlanjur muncul di mana pun, hentikan kerja dan
  laporkan ke pemilik untuk rotasi.
- Jangan deploy, ubah DNS, aktifkan penjadwal di produksi, atau jalankan migrasi pada database
  produksi tanpa penugasan tertulis dari pemilik untuk langkah itu. Kerjakan di database terpisah
  (lokal atau staging) dengan APP_MODE=live yang tidak melayani pengguna.
- Jangan mencabut token aktif hanya untuk menguji H05. Pakai simulasi.
- Jangan push ke branch main atau main-g5fjx8. Kerja di branch hermes/meta-validasi; orchestrator
  yang meninjau dan menggabungkan.
- Bila ada keputusan di luar brief (izin tambahan, akun lain, biaya, perubahan URL iklan),
  berhenti dan tanya pemilik. Jangan memperluas izin diam-diam.

## 2. Fase kerja

### Fase 1 · Akses (H01)
1. Pastikan bisnis pemilik, aplikasi Meta, akun iklan dan pengguna teknis memang terkait.
   Catat ID tersamarkan (4 digit terakhir) dan siapa yang dapat memulihkan akses.
2. Simpan token di penyimpanan rahasia server. Aplikasi hanya menyimpan referensinya
   (META_ACCESS_TOKEN_REF). Pilih versi Graph API yang didukung hari ini, kunci di
   META_GRAPH_VERSION, catat tanggal pengecekan dan rencana uji upgrade.
3. Panggil identitas akun (brief 4A). Catat nama, mata uang, timezone_name.
   Bila mata uang bukan IDR atau zona bukan Asia/Jakarta, catat; kode akan menahan konsolidasi.
4. Buktikan akun di luar daftar ditolak sebelum request (uji klien dengan ID lain).
5. Bukti bahwa tidak ada operasi ubah: daftar request (metode + path tanpa query rahasia).

### Fase 2 · Kontrak respons (validasi nama field dan paginasi)
1. Ambil satu hari tutup, level=ad, time_increment=1, field persis seperti DAILY_FIELDS di
   http-client.ts. Ambil juga reach/frequency periode (brief 4C).
2. Bandingkan bentuk respons dengan yang dibaca http-client.ts dan source.ts: nama field,
   tipe (spend berupa string desimal, impressions/klik bisa kosong), struktur paging.cursors.after,
   kode galat 4xx/429 dan header retry. Catat setiap perbedaan.
3. Simpan fixture tersamarkan di app/tests/fixtures/meta/: ganti semua ID dengan ID sintetis
   yang konsisten, hapus nama orang, hapus paging.next dan semua URL. Tambahkan uji kontrak yang
   memakai fixture itu lewat fetchImpl palsu (tanpa jaringan).
4. Bila kode harus diubah, ubah sekecil mungkin, dengan tes. Jangan ubah migrasi lama; migrasi
   baru hanya nomor 0420–0439 bila benar-benar perlu.

### Fase 3 · Sinkron uji di database terpisah
1. Jalankan sinkron manual satu akun satu hari, lalu tujuh hari tutup, lalu histori 30 hari
   (META_BACKFILL_DAYS) dalam potongan kecil. Catat jumlah halaman, baris, durasi, kuota terpakai.
2. Ulangi sinkron yang sama: total tidak boleh berubah (H04 bagian pertama).

### Fase 4 · Rekonsiliasi tujuh hari dengan Ads Manager (H02)
1. Pilih tujuh hari tutup terakhir menurut zona akun. Di Ads Manager samakan: akun, zona,
   mata uang, level iklan, tanpa breakdown, tanpa filter, termasuk iklan nonaktif/dihapus.
2. Ekspor laporan Ads Manager (CSV) dan catat waktu ekstraksi.
3. Bandingkan per iklan per hari: spend wajib cocok sampai presisi sumber. Impresi dan klik
   cocok setelah data stabil (catat bila masih berubah).
4. Isi ad_reconciliations (expected_spend = Ads Manager, actual_spend = aplikasi, discrepancies
   per baris, evidence_ref = nama berkas bukti tanpa data rahasia). Status matched atau mismatch.
5. Setiap selisih wajib punya penjelasan dan penyelesaian. Selisih yang belum selesai = H02 gagal.

### Fase 5 · Uji lain
- H03: temukan iklan dengan spend tapi nol order, dan iklan yang sudah dihentikan; keduanya
  harus tetap berbiaya pada hari relevan di /iklan dan /keuangan.
- H04: koreksi satu nominal di data uji; satu baris terganti dan ada jejak di audit_log.
- H05: simulasikan halaman kedua gagal, akses ditolak, 429. Snapshot lengkap terakhir tetap,
  status integrasi benar, saran ditahan, tidak ada loop request.
- H06: reach/frequency per tingkat dari respons periode, belanja tidak naik saat ganti tingkat.
- H07: ambil 20 contoh order Scalev nyata (data pelanggan disamarkan). Periksa apakah UTM dan
  waktu klik benar-benar sampai ke webhook Scalev. Usulan UTM: utm_source=sumber,
  utm_medium=paid_social, utm_campaign=ID kampanye, utm_term=ID ad set, utm_content=ID iklan.
  Laporkan berapa persen order punya ID iklan valid, tanpa ID, ambigu, dibantu WA.
  JANGAN mengganti URL iklan aktif; usulan perubahan URL diserahkan ke pemilik.
- H08: impor CSV darurat lewat POST /api/v1/ads/imports, setujui, lalu sinkron API untuk
  cakupan yang sama: total tidak berlipat.
- H09: rumus sudah lulus secara sintetis; cocokkan satu iklan nyata dengan Ads Manager.
- H10: cari token di bundle browser, Git, log aplikasi, log proksi, ekspor. Uji rotasi:
  pasang rahasia baru, satu request baca, alihkan referensi, satu sinkron lengkap berhasil.
  Penonaktifan token lama diputuskan pemilik.

## 3. Kondisi berhenti
Berhenti dan laporkan segera bila: token terekspos; izin yang diberikan melebihi ads_read;
akun yang terbaca bukan milik NgajiGaes; request apa pun selain GET; data Scalev atau WooWa
ikut berubah; kuota Meta mendekati batas.

## 4. Laporan akhir (isi semua, tanpa rahasia)
1. Versi Graph API + tanggal cek, lingkungan uji, ID akun tersamarkan, zona, mata uang,
   pemilik akses dan pemulih.
2. Tabel H01–H10: Lulus / Gagal / Belum diuji, bukti (berkas, tes, tangkapan tersamarkan),
   dan pemisahan jelas antara uji sintetis dan angka aktual Ads Manager.
3. Perbedaan kontrak respons vs kode dan perubahan yang kamu buat (commit, tes).
4. Rekonsiliasi tujuh hari: total, jumlah baris cocok/selisih, penjelasan tiap selisih.
5. Cakupan atribusi dari contoh order nyata dan rekomendasi UTM.
6. Perintah yang benar-benar dijalankan: sinkron manual, jeda, pemulihan, rollback, rotasi.
7. Status akhir: SIAP DIAKTIFKAN atau TERTAHAN, dengan alasan dan apa yang dibutuhkan dari pemilik.
8. Checklist bagian 7 brief, dicentang hanya yang terbukti.
```
